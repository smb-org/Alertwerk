import {
  EVENT_TYPES,
  RULE_EVENT_TYPES,
  type AlertDocument,
  type EventType,
  type Rule,
  type RuleConditions,
  type RuleEventType
} from "../shared/types";
import { guardedEventPhrase, resolveScene, stripInertMedia } from "../shared/compose";
import { deriveVideoAnchors } from "../shared/voice-parts";
import {
  CONTEXT_FIELDS, EVENT_FIELDS, fieldsForEvent, fieldsForRuleEvent,
  uncoveredLeaves
} from "../shared/catalog";
import { parseEvent, parsePersistedEvent, subscriptionUpgradeTestStamp } from "../events";
import {
  evaluate, matchesCondition, ruleNeedsRemote, validateRule,
  type DecisionTrace, type EvalEnv
} from "../rules";
import { testFixture } from "../fixtures";
import { concreteSubType } from "../shared/subscription";
import { isCounterName } from "../actions/counter";
import { changeCounterValue, type CounterChange, type CounterValueResult } from "./counter-value";
import { validateDiscordWebhookUrl } from "../actions/webhook";
import { DEFAULT_GOOGLE_TTS_VOICE, GOOGLE_TTS_VOICES, isGoogleTtsVoice } from "../shared/voice";
import { matchesBlockTerms } from "../text-policy";
import { topfiScenePlacement, type TopfiEmbed } from "../stage";
import { decryptAesGcm, encryptAesGcm } from "../crypto";
import type { ChatModerationType } from "../twitch";
import type { EventSqlRow, RuleSqlRow, WebhookTargetInput } from "./types";
import {
  isRecord, parseJson, isTwitchId, numberInRange,
  getEventActor, parseTokenEncryptionKeys, hasControlCharacters, isLogin,
  isDisplayName, validateAlertName,
  apiError, apiJson, apiValidation, checkRevision, noStoreHeaders, readApiJson, send
} from "./helpers";
import { EVENT_VERSIONS, ALERT_LIMIT, BLOCK_TERM_LIMIT, BLOCK_TERM_LENGTH, CONFIG_MAX_BYTES } from "./constants";
import { hasStoredTopfiSecret, recordTopfiSwitch } from "./topfi-credentials";
import { playedMedia, summaryWithMedia } from "./media-choice";
import { shownGiftRecipient, testGiftStamp } from "./gift-recipient";
import { mediaReferences } from "./media-references";
import { purgeRecordedMedia, recordUpload, restoreRecordedMedia, trashRecordedMedia, updateRecordedMedia } from "./changes/media";
import { AuthorizationError, confirmActor } from "./changes/authorize";
import { listTrash, trashedMediaKey } from "./changes/trash";
import { listChanges, readChange } from "./changes/list";
import { tableLookup, validateAlertDocument, validateRuleReferences, type ReferenceLookup } from "./changes/lookup";
import { applyRestore, readRestoreResponse, usesChatSlot, type ApplyRestoreInput } from "./changes/apply";
import { planRestore, type RestoreContext } from "./changes/plan";
import { readMediaUsage } from "./media-usage";
import { createWidgetRuntime, tapChat } from "./widgets/chat-tap";
import { moderateChat } from "./widgets/moderation";
import type { WidgetContext } from "./widgets/context";
import { sendWidgets, shownWidgets } from "./widgets/live";
import { handleWidgetRoute } from "./widgets/routes";
import { widgetKindUsable } from "./widgets/store";
import { missingMediaKeys, replaceMediaFile } from "./media-file";
import { readImageUrl } from "./scene-media";
import { handleOverlayRoute } from "./overlays/routes";
import { isStillPlaying, listedOverlays, playbackOverlays } from "./overlays/status";
import { alertPlaceViews, isReplayGone, takeReplayAlert, writeAlertPlaces } from "./overlays/alert-places";
import { placesToCopy } from "./overlays/place-alerts";
import { runUpload } from "./media-upload";
import { previewVoice } from "./voice-preview";
import { ChannelIngest } from "./ingest";
import {
  addListMember, addResolvedListMembers, createList, deleteList, deleteListMember, readListMembers, updateList
} from "./lists";
import { applyImport, buildExport, type ConfigTransferContext, type AllowMissing } from "./config-import";
import { alertEvents, alertRuleUsage, planAlertReplacement } from "./alert-usage";
import { confirmChatRules, followRuleNeeds, KEEP_ACTIVATION, reliableChatSlot, ruleNeeds } from "./changes/chat-activation";
import { runsOnNewerSchema, type ChangeContext } from "./changes/context";
import { alertReferences, losesReferences, ruleReferences } from "./changes/references";
import { reserveCounterNames } from "./changes/removal";
import { raiseRevisionHighWater } from "./changes/revision";
import { eventsUsingAlerts, eventsUsingCounters } from "./changes/usage";
import { eventFilter, eventRuleRef, eventTimeline, parseEventFilterNumber } from "./event-log";
import { changeElement, changeElements, changeSettings, recordNamed, type SingleChange } from "./changes/element";
import { CONFIG_GROUPS, CONFIG_ROUTE_GROUPS } from "./changes/settings";
import { isRollbackRequest, sessionEpochOf } from "../channel-request";
import type { ChangeActor, ChatSlotState } from "../shared/changes";
import { ACTOR_MISSING, actorFromHeaders, isChangeActor, requestNeedsActor } from "./changes/actor";
import { recordMember, type MemberChange } from "./changes/members";
import { countRuleHistory, ruleFromDraft } from "./rule-check";
import { newRulePosition } from "./rule-position";
import { giftPreviewFields, normalizeGiftPayload, resolvePreviewAs } from "./rule-preview";
import { lookupUsers } from "./user-lookup";

function slugCounterLabel(label: string): string {
  const slug = label.toLocaleLowerCase("de-DE").replace(/ß/gu, "ss").normalize("NFKD")
    .replace(/\p{M}/gu, "").replace(/[^a-z0-9_-]+/gu, "-").replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "");
  return slug || "zaehler";
}

/** A row of the event list: the scalar columns, payload and trace, and three fields from plan and render as JSON. */
type EventListRow = Pick<EventSqlRow, "seq" | "message_id" | "event_type" | "event_version" | "user_id" | "user_login" |
  "user_name" | "received_at" | "occurred_at" | "status" | "phase" | "rule_id" | "choice_index" | "blocked" |
  "is_test" | "delivery_id" | "payload" | "trace" | "deadline_at"> & { replay_of: string | null; media_choice: string | null;
  overlays: string | null };

interface StoredWebhookTarget {
  id: string;
  name: string;
  host: string;
  kid: string;
  iv: string;
  ct: string;
}

type AlertAnswerRow = { id: number; record_id: string; name: string; doc: string; revision: number };

export abstract class ChannelAdmin extends ChannelIngest {
  private readonly widgetRuntime = createWidgetRuntime();

  protected async handleRulesCrud(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const actor = actorFromHeaders(request.headers);
    if (!actor && requestNeedsActor(request.method, path)) return apiError(ACTOR_MISSING.error, 500);
    if (path === "/events" && request.method === "GET") return this.listEventLog(url);
    if (path === "/events/timeline" && request.method === "GET") return eventTimeline(this.ctx.storage.sql, url);
    const eventDetailMatch = path.match(/^\/events\/([1-9][0-9]*)$/u);
    if (eventDetailMatch && request.method === "GET") return this.readEventDetail(Number(eventDetailMatch[1]));
    const replayMatch = path.match(/^\/events\/([1-9][0-9]*)\/replay$/u);
    if (replayMatch && request.method === "POST") {
      if (request.body) {
        const parsed = await readApiJson(request, 1_024);
        if (!parsed.ok) return apiError(parsed.error, parsed.status);
        if (Object.keys(parsed.value).length > 0) return apiError("invalid_replay_request", 400);
      }
      return this.replayEvent(Number(replayMatch[1]), actor?.id ?? null);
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
    if (path === "/config" && request.method === "PUT") return this.updateSettingsConfig(await readApiJson(request, CONFIG_MAX_BYTES), actor!);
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
      const voice = JSON.stringify({ provider: "google", voice: parsed.value.voice });
      this.ctx.storage.transactionSync(() => changeElement(this.changeContext(), { kind: "settings", key: "voice", actor: actor!,
        now: Date.now() }, () => this.writeKv("voice_default", voice)));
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
        scene_place: topfiScenePlacement(embed, this.topfiSceneSize()) });
    }
    if (path === "/topfi" && request.method === "PUT") return await this.updateTopfiSettings(await readApiJson(request, 2_048), actor!);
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
      return this.createRule(parsed.value, actor!);
    }
    if (path === "/rules/reorder" && request.method === "POST") {
      const parsed = await readApiJson(request, 16 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.reorderRules(parsed.value, actor!);
    }
    const ruleMatch = path.match(/^\/rules\/([1-9][0-9]*)$/u);
    // Ohne Nummer: eine neue, noch nie gespeicherte Regel, die nur als Entwurf existiert.
    const previewMatch = path.match(/^\/rules\/(?:([1-9][0-9]*)\/)?preview$/u);
    if (previewMatch && request.method === "POST") {
      // Ein Entwurf darf so groß sein wie beim Speichern.
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.previewRule(previewMatch[1] ? Number(previewMatch[1]) : null, parsed.value);
    }
    if (ruleMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateRule(Number(ruleMatch[1]), parsed.value, actor!, isRollbackRequest(request));
    }
    if (ruleMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteRule(Number(ruleMatch[1]), parsed.value, actor!, isRollbackRequest(request));
    }
    if (path === "/alerts" && request.method === "GET") {
      return apiJson({ alerts: this.ctx.storage.sql.exec<AlertAnswerRow>(
        "SELECT id, record_id, name, doc, revision FROM alert ORDER BY id").toArray().map(this.alertDescriber()) });
    }
    if (path === "/alerts" && request.method === "POST") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createAlert(parsed.value, actor!);
    }
    const usageMatch = path.match(/^\/alerts\/([1-9][0-9]*)\/usage$/u);
    if (usageMatch && request.method === "GET") return this.readAlertUsage(Number(usageMatch[1]));
    const alertMatch = path.match(/^\/alerts\/([1-9][0-9]*)$/u);
    if (alertMatch && request.method === "GET") {
      const row = this.ctx.storage.sql.exec<AlertAnswerRow>(
        "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", Number(alertMatch[1])
      ).toArray()[0];
      return row ? apiJson(this.alertDescriber()(row)) : apiError("alert_not_found", 404);
    }
    if (alertMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateAlert(Number(alertMatch[1]), parsed.value, actor!);
    }
    if (alertMatch && request.method === "DELETE") {
      // Room for one entry per rule that is switched over along with the deletion: 100 rules per event type.
      const parsed = await readApiJson(request, RULE_EVENT_TYPES.length * 100 * 256);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      let confirmed = actor!;
      if (parsed.value.rules !== undefined) {
        try {
          // The last `await` before rules are switched over, see `changeTrash`.
          confirmed = await confirmActor(this.env, this.readKv("channel_id") ?? "", actor!, sessionEpochOf(request),
            ["owner", "manager", "admin"]);
        } catch (error) {
          if (error instanceof AuthorizationError) return apiError(error.code, error.status);
          throw error;
        }
      }
      return this.deleteAlert(Number(alertMatch[1]), parsed.value, confirmed);
    }
    if (path === "/media" && request.method === "GET") return this.readMedia();
    if (path === "/media" && request.method === "POST") return this.createMedia(request, actor!);
    const fileMatch = path.match(/^\/media\/([1-9][0-9]*)\/file$/u);
    if (fileMatch && request.method === "POST") return this.replaceFile(request, Number(fileMatch[1]), actor!);
    if (path === "/media/trash" && request.method === "GET") return apiJson({ media: listTrash(this.changeContext(), Date.now()) });
    if (path === "/changes" && request.method === "GET") return listChanges(this.changeContext(), url.searchParams, Date.now());
    const changeMatch = path.match(/^\/changes\/([1-9][0-9]*)$/u);
    if (changeMatch && request.method === "GET") {
      return readChange(this.changeContext(), Number(changeMatch[1]), url.searchParams, Date.now());
    }
    const trashMatch = path.match(/^\/media\/([1-9][0-9]*)\/(restore|purge)$/u);
    if (trashMatch && request.method === "POST") {
      return this.changeTrash(request, Number(trashMatch[1]), trashMatch[2] as "restore" | "purge", actor!);
    }
    const mediaMatch = path.match(/^\/media\/([1-9][0-9]*)$/u);
    if (mediaMatch && request.method === "PATCH") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateMedia(Number(mediaMatch[1]), parsed.value, actor!);
    }
    if (mediaMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return await this.deleteMedia(Number(mediaMatch[1]), parsed.value, actor!);
    }
    if (path === "/users/lookup" && request.method === "GET") return lookupUsers(url.searchParams, this);
    if (path === "/lists" && request.method === "GET") {
      return apiJson({ lists: this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
        "SELECT id, record_id, name, system, revision FROM user_list ORDER BY system DESC, name COLLATE NOCASE"
      ).toArray().map((row) => ({ id: row.id, record_id: row.record_id, name: row.name,
        system: row.system === 1, revision: row.revision })) });
    }
    if (path === "/lists" && request.method === "POST") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return createList(this.changeContext(), parsed.value, actor!);
    }
    const listMembersMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members$/u);
    if (listMembersMatch && request.method === "GET") {
      return readListMembers(this.changeContext(), Number(listMembersMatch[1]), url);
    }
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
        let resolved: unknown[];
        try { resolved = await this.getUsersByLogins(logins as string[]); } catch { return apiError("helix_unavailable", 502); }
        const byLogin = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.login.toLowerCase(), user]));
        const members = (logins as string[]).map((login) => byLogin.get(login.toLowerCase())).filter(
          (user): user is HelixUserRecord => user !== undefined
        ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
        const missing = (logins as string[]).filter((login) => !byLogin.has(login.toLowerCase()));
        if (members.length === 0) return apiJson({ error: "validation_failed",
          fields: [{ field: "logins", code: "user_not_found", values: missing }] }, 400);
        return addResolvedListMembers(this.changeContext(), Number(listMembersMatch[1]), parsed.value,
          members, actor!, missing);
      }
      if (Array.isArray(parsed.value.user_ids)) {
        const userIds = parsed.value.user_ids;
        if (userIds.length < 1 || userIds.length > 100 ||
            !userIds.every((userId) => typeof userId === "string" && isTwitchId(userId)) ||
            new Set(userIds as string[]).size !== userIds.length) {
          return apiValidation([{ field: "user_ids", code: "members" }]);
        }
        let resolved: unknown[];
        try { resolved = await this.getUsersByIds(userIds as string[]); } catch { return apiError("helix_unavailable", 502); }
        const byId = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.id, user]));
        const members = (userIds as string[]).map((userId) => byId.get(userId)).filter(
          (user): user is HelixUserRecord => user !== undefined
        ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
        const missing = (userIds as string[]).filter((userId) => !byId.has(userId));
        if (members.length === 0) return apiJson({ error: "validation_failed",
          fields: [{ field: "user_ids", code: "user_not_found", values: missing }] }, 400);
        return addResolvedListMembers(this.changeContext(), Number(listMembersMatch[1]), parsed.value,
          members, actor!, missing, "user_ids");
      }
      return addListMember(this.changeContext(), Number(listMembersMatch[1]), parsed.value, actor!);
    }
    const listMemberMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members\/([0-9]{1,25})$/u);
    if (listMemberMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return deleteListMember(this.changeContext(), Number(listMemberMatch[1]), listMemberMatch[2]!, parsed.value,
        actor!);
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
      return updateList(this.changeContext(), Number(listMatch[1]), parsed.value, actor!);
    }
    if (listMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return deleteList(this.changeContext(), Number(listMatch[1]), parsed.value, actor!);
    }
    return await this.handleWidgets(request, path, actor!) ?? await this.handleOverlays(request, path, actor!) ??
      apiError("not_found", 404);
  }

  private async handleWidgets(request: Request, path: string, actor: ChangeActor): Promise<Response | null> {
    const response = await handleWidgetRoute({ ...this.chatActivationContext(), ...this.widgetContext() }, request, path, actor);
    // Showing, hiding and deleting move the time at which the next widget has to be hidden.
    if (response?.ok && request.method !== "GET") await this.nextWake();
    return response;
  }

  private async handleOverlays(request: Request, path: string, actor: ChangeActor): Promise<Response | null> {
    const response = await handleOverlayRoute({ ...this.widgetContext(),
      confirmOwner: (person) => confirmActor(this.env, this.directoryChannelId() ?? "", person, sessionEpochOf(request), ["owner", "admin"]),
      refreshOverlayTokens: () => this.refreshOverlayTokens(),
      bumpTopfiVersion: () => { this.bumpTopfiOverlayConfigVersion(); },
      notifyTopfi: () => { this.notifyTopfiOverlayConfigChanged(); }
    }, request, path, actor);
    // Also if no page was open: an alert that waits may have lost its scene, or found one.
    if (response?.ok && request.method !== "GET") await this.nextWake();
    return response;
  }

  private listEventLog(url: URL): Response {
    const filter = eventFilter(url.searchParams, ["before", "limit"]);
    const before = parseEventFilterNumber(url.searchParams.get("before"));
    const limitValue = parseEventFilterNumber(url.searchParams.get("limit"));
    const limit = limitValue ?? 50;
    if (!filter || before === null && url.searchParams.has("before") ||
        limitValue === null && url.searchParams.has("limit") || limit < 1 || limit > 100) {
      return apiError("invalid_event_filter", 400);
    }
    const { where, values } = filter;
    if (before !== null) { where.push("seq < ?"); values.push(before); }
    // Only the fields of the list: a stored scene can be large, and broken JSON in plan or render yields NULL.
    const rows = this.ctx.storage.sql.exec<EventListRow>(
      `SELECT seq, message_id, event_type, event_version, user_id, user_login, user_name, received_at, occurred_at,
         status, phase, rule_id, choice_index, blocked, is_test, delivery_id, payload, trace, deadline_at,
         CASE WHEN json_valid(plan) THEN plan -> '$.replay_of' END AS replay_of,
         CASE WHEN json_valid(render) THEN render -> '$.media_choice' END AS media_choice,
         CASE WHEN json_valid(render) THEN render -> '$.overlays' END AS overlays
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
      status: row.status, phase: row.phase, rule_id: row.rule_id, ...eventRuleRef(trace, row.rule_id),
      rule_name: isRecord(matched) && typeof matched.name === "string" ? matched.name : null,
      choice_index: row.choice_index, blocked: row.blocked === 1, is_test: row.is_test === 1,
      delivery_id: row.delivery_id, replay_of: Number.isSafeInteger(replayOf) ? replayOf : null,
      overlays: listedOverlays(parseJson(row.overlays)),
      ...(isStillPlaying(row, Date.now()) ? { still_playing: true } : {})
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
      media_choice: playedMedia(render), personal_media_issue: render.personal_media_issue,
      overlays: playbackOverlays(this.alertPlaceContext(), render)
    };
    return apiJson({ event: {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      received_at: row.received_at, occurred_at: row.occurred_at,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      status: row.status, phase: row.phase, blocked, is_test: row.is_test === 1,
      rule_id: row.rule_id, ...eventRuleRef(traceValue, row.rule_id), choice_index: row.choice_index,
      delivery_id: row.delivery_id,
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
    const giftRecipient = source.event_type === "channel.subscription.gift"
      ? shownGiftRecipient(parseJson(source.payload)) : null;
    if (this.isBlockedActor({ id: source.user_id, login: source.user_login, name: source.user_name }) ||
        giftRecipient !== null && this.isBlockedActor(giftRecipient) ||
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
    const replayAlert = takeReplayAlert(render, parseJson(source.plan));
    if (replayAlert && isReplayGone(this.alertPlaceContext(), replayAlert)) return apiError("replay_overlay_gone", 409);
    const plan = { replay_of: source.seq, rule_id: source.rule_id, choice_index: source.choice_index,
      replayed_by: replayedBy && isTwitchId(replayedBy) ? replayedBy : null,
      ctx: {}, actions: [], text_override: null, ...(replayAlert ? { replay_alert: replayAlert } : {}) };
    const ref = eventRuleRef(parseJson(source.trace), source.rule_id);
    const trace: DecisionTrace = { v: 1, checked_at: now, blocked: source.blocked === 1, rules: [], reason: "replay",
      ...(ref.rule_record_id ? { rule_ref: { record_id: ref.rule_record_id, revision: ref.rule_revision! } } : {}) };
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

  private createRule(value: Record<string, unknown>, actor: ChangeActor): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type)) {
      return apiValidation([{ field: "event_type", code: "event_type" }]);
    }
    const eventType = value.event_type as RuleEventType;
    const draft: Record<string, unknown> = { ...value, is_fallback: false, is_legacy_fallback: false };
    delete draft.activation;
    delete draft.after_record_id;
    const errors = validateRule(draft, eventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = validateRuleReferences(this.references(), conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rule WHERE event_type = ?", eventType).one().n;
    if (count >= 100) return apiError("rule_limit", 409);
    const now = Date.now();
    const needsBefore = ruleNeeds(this.chatActivationContext());
    const position = newRulePosition(this.ctx.storage.sql, eventType, value.after_record_id);
    if (position === null) return apiValidation([{ field: "after_record_id", code: "not_found" }]);
    const changes = this.changeContext();
    const recordId = crypto.randomUUID();
    const id = this.applySubscriptionCoverageChange(now, () => changeElement(changes, { kind: "rule", key: recordId, actor, now }, () => {
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position + 1 WHERE event_type = ? AND position >= ?",
        eventType, position);
      this.ctx.storage.sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at, record_id,
           include_gifts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        eventType, position, value.enabled === false ? 0 : 1, String(value.name).trim(),
        JSON.stringify(conditions), typeof value.text_override === "string" ? value.text_override : null,
        value.cooldown_s, value.cooldown_scope, value.priority,
        JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(eventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, recordId,
        value.include_gifts === true ? 1 : 0
      );
      return this.ctx.storage.sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id;
    }));
    this.invalidateRuleCache();
    followRuleNeeds(this.chatActivationContext(), needsBefore);
    return apiJson({ ...this.readRule(id), revision: 1 }, 201);
  }

  private updateRule(id: number, value: Record<string, unknown>, actor: ChangeActor, rollback: boolean): Response {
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
    // The dashboard sends back the rule it got. The note is the server's, and saving ends it.
    delete draft.activation;
    const errors = validateRule(draft, row.event_type as RuleEventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = validateRuleReferences(this.references(), conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    if (!rollback && runsOnNewerSchema(this.changeContext()) &&
        losesReferences(ruleReferences(this.ruleFromRow(row)), ruleReferences(draft))) return apiError("delete_locked", 503);
    const needsBefore = ruleNeeds(this.chatActivationContext());
    const nextRevision = row.revision + 1;
    const now = Date.now();
    const changes = this.changeContext();
    const change = { kind: "rule", key: row.record_id, actor, now, rollback } as const;
    this.applySubscriptionCoverageChange(now, () => changeElement(changes, change, () => this.ctx.storage.sql.exec(
        `UPDATE rule SET enabled = ?, name = ?, conditions = ?, text_override = ?, cooldown_s = ?, cooldown_scope = ?,
           priority = ?, always_actions = ?, choices = ?, needs_remote = ?, tts_user_text = ?, updated_at = ?,
           revision = ?, include_gifts = ?, activation_state = NULL, activation_revision = NULL, activation_operation = NULL
         WHERE id = ? AND revision = ? AND record_id = ?`,
        row.is_fallback === 1 ? 1 : value.enabled === false ? 0 : 1, String(value.name).trim(), JSON.stringify(conditions),
        typeof value.text_override === "string" ? value.text_override : null, value.cooldown_s, value.cooldown_scope,
        value.priority, JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(row.event_type as RuleEventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, nextRevision,
        typeof value.include_gifts === "boolean" ? (value.include_gifts ? 1 : 0) : row.include_gifts,
        id, row.revision, row.record_id
      )));
    this.invalidateRuleCache();
    followRuleNeeds(this.chatActivationContext(), needsBefore);
    return apiJson(this.readRule(id));
  }

  private deleteRule(id: number, value: Record<string, unknown>, actor: ChangeActor, rollback: boolean): Response {
    // A rejected new rule must not stay behind, so the Worker may take back its own write.
    if (!rollback && runsOnNewerSchema(this.changeContext())) return apiError("delete_locked", 503);
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; event_type: string; position: number; is_fallback: number; revision: number }>(
      "SELECT id, record_id, event_type, position, is_fallback, revision FROM rule WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    if (row.is_fallback === 1) return apiError("fallback_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const needsBefore = ruleNeeds(this.chatActivationContext());
    const now = Date.now();
    const changes = this.changeContext();
    const change = { kind: "rule", key: row.record_id, actor, now, rollback } as const;
    this.applySubscriptionCoverageChange(now, () => changeElement(changes, change, () => {
      raiseRevisionHighWater(changes, row.revision);
      this.ctx.storage.sql.exec("DELETE FROM rule WHERE id = ? AND revision = ? AND record_id = ?",
        id, row.revision, row.record_id);
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position - 1 WHERE event_type = ? AND position > ?",
        row.event_type, row.position);
    }));
    this.invalidateRuleCache();
    followRuleNeeds(this.chatActivationContext(), needsBefore);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private reorderRules(value: Record<string, unknown>, actor: ChangeActor): Response {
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
    const now = Date.now();
    const change = { kind: "rule_order", key: value.event_type as RuleEventType, action: "reorder", actor, now } as const;
    this.ctx.storage.transactionSync(() => changeElement(this.changeContext(), change, () => {
      ids.forEach((id, position) => {
        const row = rows.find((candidate) => candidate.id === id);
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", id)
          .toArray()[0]?.position;
        if (row && current !== position) this.ctx.storage.sql.exec(
          `UPDATE rule SET position = ?, revision = revision + 1, updated_at = ?, ${KEEP_ACTIVATION} WHERE id = ?`,
          position, now, id
        );
      });
      const legacyFallback = rows.find((row) => row.is_legacy_fallback === 1);
      if (legacyFallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?",
          legacyFallback.id).toArray()[0]?.position;
        if (current !== ids.length) this.ctx.storage.sql.exec(
          `UPDATE rule SET position = ?, revision = revision + 1, updated_at = ?, ${KEEP_ACTIVATION} WHERE id = ?`,
          ids.length, now, legacyFallback.id);
      }
      const fallback = rows.find((row) => row.is_fallback === 1);
      if (fallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", fallback.id)
          .toArray()[0]?.position;
        const fallbackPosition = ids.length + (legacyFallback ? 1 : 0);
        if (current !== fallbackPosition) this.ctx.storage.sql.exec(
          `UPDATE rule SET position = ?, revision = revision + 1, updated_at = ?, ${KEEP_ACTIVATION} WHERE id = ?`,
          fallbackPosition, now, fallback.id);
      }
    }));
    this.invalidateRuleCache();
    return apiJson({ rules: this.readRules(value.event_type as RuleEventType) });
  }

  private readRule(id: number): Record<string, unknown> {
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) throw new Error("rule_not_found");
    return this.ruleFromRow(row) as unknown as Record<string, unknown>;
  }

  private previewRule(id: number | null, value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) => !["draft", "event", "fields", "force_choice", "as", "history"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    if (value.history !== undefined && typeof value.history !== "boolean") return apiValidation([{ field: "history", code: "boolean" }]);
    const row = id === null ? undefined
      : this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (id !== null && !row) return apiError("rule_not_found", 404);
    const saved = row ? this.ruleFromRow(row) : null;
    const rule = value.draft === undefined && saved ? saved : ruleFromDraft(this.references(), value.draft, saved);
    if (Array.isArray(rule)) return apiValidation(rule);
    const type = rule.event_type;
    const previewAs = resolvePreviewAs(value.as, { event_type: type, include_gifts: rule.include_gifts ? 1 : 0 });
    if (typeof previewAs === "object") return apiValidation([previewAs]);
    if (value.event !== undefined && value.fields !== undefined) {
      return apiValidation([{ field: "event", code: "mutually_exclusive" }]);
    }
    if (value.event !== undefined && !isRecord(value.event)) return apiValidation([{ field: "event", code: "object_required" }]);
    if (value.fields !== undefined && !isRecord(value.fields)) return apiValidation([{ field: "fields", code: "object_required" }]);
    const channelId = this.readKv("channel_id") ?? "1";
    const givenFields = isRecord(value.fields)
      ? (previewAs === "gift" ? giftPreviewFields(value.fields) : value.fields) : undefined;
    const incomingType: EventType = previewAs === "gift" ? "channel.subscription.gift" : type === "alertwerk.sub"
      ? concreteSubType(value.event !== undefined
        ? { payload: value.event as Record<string, unknown> }
        : { fields: isRecord(value.fields) ? value.fields : {},
          conditions: Array.isArray(rule.conditions?.all) ? rule.conditions : { v: 1, all: [] } })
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
    let rawEvent = isRecord(value.event) ? value.event : testFixture(incomingType, previewFields,
      { broadcasterId: channelId, actorId: "preview-user" });
    if (previewAs === "gift") rawEvent = normalizeGiftPayload(rawEvent);
    if (incomingType === "channel.subscribe") {
      rawEvent = { ...rawEvent, alertwerk_sub: subscriptionUpgradeTestStamp(
        isRecord(value.fields) ? value.fields : {}) };
    }
    if (incomingType === "channel.subscription.gift") {
      rawEvent = { ...rawEvent, alertwerk_gift: testGiftStamp(value.fields, getEventActor(rawEvent, incomingType),
        (who) => this.isBlockedActor(who)) };
    }
    const parsed = parseEvent(incomingType, EVENT_VERSIONS[incomingType], rawEvent);
    if (!parsed.ok) return apiValidation([{ field: parsed.field, code: "event_shape" }]);
    const forceChoice = value.force_choice;
    try {
      if (forceChoice !== undefined && (!Number.isInteger(forceChoice) || (forceChoice as number) < 0 ||
          (forceChoice as number) >= rule.choices.length)) {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      const actor = getEventActor(rawEvent, incomingType);
      const now = Date.now();
      const blocked = actor !== null && (this.isBlockedActor(actor));
      const snapshot = this.captureContext(parsed.event, actor, blocked, now, true, [rule], true);
      const listContains = (listId: number, userId: string): boolean => this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
      ).toArray().length > 0;
      const env: EvalEnv = {
        now,
        rulesFor: () => [rule],
        random: () => 0,
        snapshot: () => snapshot,
        inBlocklist: (userId) => this.isBlocklistedId(userId),
        nameHitsTerms: (candidate) => this.nameHitsBlockTerms(candidate),
        listContains,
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
      const decision = evaluate(parsed.event, env, { allowRemote: false, snapshot, isTest: true, forceRuleId: rule.id,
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
          type: parsed.event.type, placeholders: { ...parsed.event.placeholders, event: guardedEventPhrase(parsed.event.type,
            parsed.event.placeholders, { blocked, blockTerms: this.blockTerms() }) },
          blocked, isAnonymous: rawEvent.is_anonymous === true
        }, { textOverride: rule.text_override });
        const mainTextIds = new Set(doc.layers.filter((layer) => layer.type === "text" && layer.role === "main")
          .map((layer) => layer.id));
        const visibleText = scene.layers.filter((layer) => layer.type === "text");
        const main = visibleText.find((layer) => mainTextIds.has(layer.id)) ?? visibleText[0];
        text = main?.text ?? null;
      }
      return apiJson({ matched: decision.kind === "match", conditions: conditionResults, decision,
        ...(decision.kind === "match" ? { plan: decision.plan, delegated_to_topfi: delegatedToTopfi } : {}), text,
        // Up to 200 stored events; the dashboard only asks for them while the details are open.
        ...(value.history === false ? {} : { history: countRuleHistory(this.ctx.storage.sql, rule, listContains) }) });
    } catch (error) {
      if (error instanceof RangeError && error.message === "force_choice_range") {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      throw error;
    }
  }

  private readAlertUsage(id: number): Response {
    const alert = this.ctx.storage.sql.exec<{ id: number; revision: number; record_id: string }>(
      "SELECT id, revision, record_id FROM alert WHERE id = ?", id).toArray()[0];
    return alert ? apiJson({ alert, rules: alertRuleUsage(this.allRules(), id),
      events: alertEvents(this.ctx.storage.sql, id) }) : apiError("alert_not_found", 404);
  }

  /** Turns stored alerts into what the API says about them, with their places. Take one for all alerts of an answer. */
  private alertDescriber(): (row: AlertAnswerRow) => Record<string, unknown> {
    const placesOf = alertPlaceViews(this.alertPlaceContext());
    return (row) => {
      const doc = stripInertMedia(parseJson(row.doc));
      return { ...row, doc, places: placesOf(row.record_id, doc) };
    };
  }

  private createAlert(value: Record<string, unknown>, actor: ChangeActor): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
    if (count >= ALERT_LIMIT) return apiError("alert_limit", 409);
    const doc = deriveVideoAnchors(stripInertMedia(value.doc));
    const validation = validateAlertDocument(this.references(), doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    const name = String(value.name).trim();
    if (this.alertNameIsTaken(name)) return apiError("alert_name_exists", 409);
    const places = value.copy_of === undefined ? [] : placesToCopy(this.alertPlaceContext(), value.copy_of);
    if (!places) return apiValidation([{ field: "copy_of", code: "not_found" }]);
    const now = Date.now();
    const recordId = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => changeElement(this.changeContext(), { kind: "alert", key: recordId, actor, now }, () => {
      this.ctx.storage.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
        name, JSON.stringify(doc), now, recordId);
      writeAlertPlaces(this.ctx.storage, recordId, places);
    }));
    const row = this.ctx.storage.sql.exec<AlertAnswerRow>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE name = ?", name
    ).one();
    return apiJson(this.alertDescriber()(row), 201);
  }

  private updateAlert(id: number, value: Record<string, unknown>, actor: ChangeActor): Response {
    const row = this.ctx.storage.sql.exec<AlertAnswerRow>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const doc = deriveVideoAnchors(stripInertMedia(value.doc));
    const validation = validateAlertDocument(this.references(), doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    const name = String(value.name).trim();
    if (this.alertNameIsTaken(name, id)) return apiError("alert_name_exists", 409);
    const changes = this.changeContext();
    if (runsOnNewerSchema(changes) &&
        losesReferences(alertReferences(parseJson(row.doc)), alertReferences(doc))) return apiError("delete_locked", 503);
    const needsBefore = ruleNeeds(this.chatActivationContext());
    const now = Date.now();
    this.ctx.storage.transactionSync(() => changeElement(changes, { kind: "alert", key: row.record_id, actor, now }, () =>
      this.ctx.storage.sql.exec(
        "UPDATE alert SET name = ?, doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        name, JSON.stringify(doc), now, id, row.revision, row.record_id
      )));
    const updated = this.ctx.storage.sql.exec<AlertAnswerRow>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).one();
    followRuleNeeds(this.chatActivationContext(), needsBefore);
    // A saved edit may change the entry that is already loaded ahead; the scheduler decides whether to load again.
    this.trackBackgroundWork(this.nextWake());
    return apiJson(this.alertDescriber()(updated));
  }

  private deleteAlert(id: number, value: Record<string, unknown>, actor: ChangeActor): Response {
    if (runsOnNewerSchema(this.changeContext())) return apiError("delete_locked", 503);
    const row = this.ctx.storage.sql.exec<{ revision: number; record_id: string }>(
      "SELECT revision, record_id FROM alert WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    let replaced: Rule[] = [];
    if (value.rules !== undefined) {
      const plan = planAlertReplacement(this.allRules(), id, value.rules, (other) =>
        this.ctx.storage.sql.exec<{ record_id: string }>("SELECT record_id FROM alert WHERE id = ?", other)
          .toArray()[0]?.record_id);
      if ("error" in plan) return apiError(plan.error, plan.status, plan.extra);
      replaced = plan.rules;
    }
    const usedBy: Array<Record<string, unknown>> = [];
    for (const rule of this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
      if (replaced.some((item) => item.id === rule.id)) continue;
      const actions = parseJson(rule.always_actions);
      const choices = parseJson(rule.choices);
      const mentions = (items: unknown): boolean => Array.isArray(items) && items.some((item) => isRecord(item) &&
        (item.type === "alert" && item.alert_id === id || item.type === "topfi" && item.fallback_alert_id === id));
      if (mentions(actions) || (Array.isArray(choices) && choices.some((choice) => isRecord(choice) && mentions(choice.actions)))) {
        usedBy.push({ kind: "rule", id: rule.id, name: rule.name });
      }
    }
    usedBy.push(...eventsUsingAlerts(this.ctx.storage, new Set([id])).map((event) => ({ ...event })));
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    const changes = this.changeContext();
    const change = { kind: "alert", key: row.record_id, actor, now: Date.now() } as const;
    const remove = (): void => {
      raiseRevisionHighWater(changes, row.revision);
      this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ? AND revision = ? AND record_id = ?",
        id, row.revision, row.record_id);
    };
    if (replaced.length === 0) this.ctx.storage.transactionSync(() => changeElement(changes, change, remove));
    else this.replaceRuleActions(replaced, change, remove);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private allRules(): Rule[] {
    return this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule ORDER BY event_type, position, id").toArray()
      .map((row) => this.ruleFromRow(row));
  }

  /** Writes the new actions of several rules and deletes with `remove`, as one history entry in one transaction. */
  private replaceRuleActions(rules: Rule[], deletion: SingleChange, remove: () => void): void {
    const { now } = deletion;
    const changes = this.changeContext();
    const elements = [deletion, ...rules.map((rule) => ({ kind: "rule" as const, key: rule.record_id! }))];
    const needsBefore = ruleNeeds(this.chatActivationContext());
    this.applySubscriptionCoverageChange(now, () => changeElements(changes,
      { elements, action: "delete", actor: deletion.actor, now }, () => {
        for (const rule of rules) {
          this.ctx.storage.sql.exec(
            "UPDATE rule SET always_actions = ?, choices = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
            JSON.stringify(rule.always_actions), JSON.stringify(rule.choices), now, rule.id);
        }
        remove();
      }));
    this.invalidateRuleCache();
    followRuleNeeds(this.chatActivationContext(), needsBefore);
  }

  private alertNameIsTaken(name: string, exceptId = 0): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 FROM alert WHERE name = ? AND id <> ?", name, exceptId).toArray().length > 0;
  }

  private references(): ReferenceLookup {
    return tableLookup(this.changeContext(), () => this.readWebhookTargetRows());
  }

  private updateSettingsConfig(parsed: Awaited<ReturnType<typeof readApiJson>>, actor: ChangeActor): Response {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const settings = this.prepareSettingsConfig(parsed.value);
    if (settings instanceof Response) return settings;
    const shownBefore = shownWidgets(this.widgetContext());
    this.ctx.storage.transactionSync(() =>
      changeSettings(this.changeContext(), { groups: CONFIG_ROUTE_GROUPS, actor, now: Date.now() }, settings.save));
    settings.announce();
    // Widgets are placed relative to the scene, and must not show a word any longer once its term is blocked.
    if (shownWidgets(this.widgetContext()) !== shownBefore) this.notifyWidgets();
    return apiJson(settings.saved);
  }

  /**
   * Only checks. Call `save` in a transaction that also records the change, and `announce` once that is committed. It tells
   * the pages nothing about widgets: only the caller knows what they showed before its transaction.
   */
  private prepareSettingsConfig(value: Record<string, unknown>):
      Response | { save: () => void; announce: () => void; saved: Record<string, unknown> } {
    const allowed: string[] = ["expected_revision", "block_terms", ...Object.values(CONFIG_GROUPS).flat()];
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
      if (!Array.isArray(value.block_terms) || value.block_terms.length > BLOCK_TERM_LIMIT ||
          !value.block_terms.every((term) => typeof term === "string" && term.trim().length > 0 &&
            term.trim().length <= BLOCK_TERM_LENGTH && !hasControlCharacters(term))) {
        return apiValidation([{ field: "block_terms", code: "terms" }]);
      }
      terms = [...new Set(value.block_terms.map((term) => term.trim()))];
    }
    const save = (): void => {
      this.writeKv("config", JSON.stringify(next));
      if (terms) this.writeKv("block_terms", JSON.stringify(terms));
      this.writeKv("settings_revision", String(currentRevision + 1));
      if (sceneSizeChanged) this.bumpTopfiOverlayConfigVersion();
    };
    const announce = (): void => {
      if (sceneSizeChanged) this.notifyTopfiOverlayConfigChanged();
    };
    return { save, announce,
      saved: { config: next, block_terms: terms ?? this.blockTerms(), revision: currentRevision + 1 } };
  }

  private async previewVoice(parsed: Awaited<ReturnType<typeof readApiJson>>): Promise<Response> {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    return await previewVoice({ storage: this.ctx.storage, readKv: (key) => this.readKv(key),
      writeKv: (key, value) => this.writeKv(key, value), blockTerms: () => this.blockTerms(),
      env: this.actionEnvironment(), bucket: this.env.MEDIA, fetcher: this.fetchActionNetwork.bind(this) }, parsed.value);
  }

  private async updateTopfiSettings(parsed: Awaited<ReturnType<typeof readApiJson>>, actor: ChangeActor): Promise<Response> {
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
    if (Object.keys(value).some((key) => !["enabled", "embed", "scene_place", "expected_scene_place", "expected_overlay", "preview_media_id"].includes(key)) ||
        (Object.hasOwn(value, "enabled") && typeof value.enabled !== "boolean") ||
        (Object.hasOwn(value, "expected_scene_place") &&
          (!Object.hasOwn(value, "scene_place") || !validPlace(value.expected_scene_place))) ||
        (Object.hasOwn(value, "expected_overlay") && (!Object.hasOwn(value, "scene_place") ||
          typeof value.expected_overlay !== "string" || value.expected_overlay === "")) ||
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
      const currentPlace = topfiScenePlacement(currentEmbed, this.topfiSceneSize());
      const expectedPlace = value.expected_scene_place as Record<string, number> | undefined;
      if (expectedPlace && (expectedPlace.x !== currentPlace.x || expectedPlace.y !== currentPlace.y ||
          expectedPlace.sw !== currentPlace.sw)) return apiError("revision_conflict", 409);
      // Scenes of one format share the coordinates, so those do not tell whether Topfi was moved.
      if (Object.hasOwn(value, "expected_overlay") && value.expected_overlay !== this.topfiOverlay()) {
        return apiError("revision_conflict", 409);
      }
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
      scene_place: topfiScenePlacement(embed, this.topfiSceneSize()) };
    // The scene a later version put Topfi in. It stays stored and is no part of the answer.
    const overlay = isRecord(stored) && typeof stored.overlay === "string" && stored.overlay ? { overlay: stored.overlay } : {};
    const embedChanged = currentEmbed.x !== x || currentEmbed.foot !== foot || currentEmbed.size !== size ||
      currentEmbed.subtitles !== subtitles;
    const enabledChanged = enabled !== this.topfiDelegationEnabled();
    const overlayChanged = embedChanged || enabledChanged;
    const change = { kind: "settings", key: "topfi", actor, now: Date.now() } as const;
    this.ctx.storage.transactionSync(() => changeElement(this.changeContext(), change, () => {
      this.writeKv("topfi", JSON.stringify({ ...config, ...overlay }));
      if (enabledChanged) recordTopfiSwitch(this.topfiCredentialContext());
      if (overlayChanged) this.bumpTopfiOverlayConfigVersion();
    }));
    if (overlayChanged) this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return apiJson(config);
  }

  private async replaceFile(request: Request, id: number, actor: ChangeActor): Promise<Response> {
    const response = await replaceMediaFile({ env: this.env, changes: this.changeContext(), request, id, actor,
      channelId: this.readKv("channel_id"), directoryChannelId: this.directoryChannelId() ?? "",
      wake: () => this.trackBackgroundWork(this.nextWake()),
      usedBy: () => mediaReferences(this.changeContext()).get(id) ?? [],
      shownWidgets: () => shownWidgets(this.widgetContext()), notifyWidgets: () => { this.notifyWidgets(); } });
    if (response.ok) await this.nextWake();
    return response;
  }

  private async readMedia(): Promise<Response> {
    const rows = this.ctx.storage.sql.exec<{
      id: number; r2_key: string; kind: "image" | "video" | "audio"; mime: string; bytes: number;
      duration_ms: number | null; width: number | null; height: number | null; name: string; created_at: number;
      trim_start_ms: number | null; trim_end_ms: number | null;
    }>("SELECT id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at, trim_start_ms, trim_end_ms FROM media WHERE pending_deletion = 0 ORDER BY created_at DESC, id DESC")
      .toArray();
    const missing = await missingMediaKeys(this.env.MEDIA, this.readKv("channel_id"), rows.map((row) => row.r2_key));
    const references = mediaReferences(this.changeContext());
    return apiJson({ media: rows.map((row) => ({
      id: row.id, kind: row.kind, mime: row.mime, bytes: row.bytes, duration_ms: row.duration_ms,
      width: row.width, height: row.height, name: row.name, created_at: row.created_at,
      trim_start_ms: row.trim_start_ms, trim_end_ms: row.trim_end_ms,
      url: `/media/${encodeURIComponent(row.r2_key)}`, used_by: references.get(row.id) ?? [],
      // Left out if R2 could not be asked.
      ...(missing ? { file_missing: missing.has(row.r2_key) } : {})
    })), usage: readMediaUsage(this.ctx.storage.sql, Date.now()) });
  }

  private async createMedia(request: Request, actor: ChangeActor): Promise<Response> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isTwitchId(channelId)) return apiError("channel_unavailable", 503);
    const changes = this.changeContext();
    return runUpload({ env: this.env, changes, channelId, request,
      wake: () => this.trackBackgroundWork(this.nextWake()) }, async (media, save) => {
      let confirmed: ChangeActor;
      try {
        // The last `await` before the transaction: nothing can take the role away unnoticed.
        confirmed = await confirmActor(this.env, this.directoryChannelId() ?? "", actor, sessionEpochOf(request),
          ["owner", "manager", "admin"]);
      } catch (error) {
        if (error instanceof AuthorizationError) return apiError(error.code, error.status);
        throw error;
      }
      const refused = save(() => {
        const now = Date.now();
        const { id } = this.ctx.storage.sql.exec<{ id: number }>(
          `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?) RETURNING id`,
          media.key, media.kind, media.mime, media.bytes, media.durationMs, media.name, now
        ).one();
        recordUpload(changes, id, confirmed, now);
      });
      if (refused) return refused;
      const row = this.ctx.storage.sql.exec<{
        id: number; kind: string; mime: string; bytes: number; duration_ms: number | null; name: string; created_at: number;
      }>("SELECT id, kind, mime, bytes, duration_ms, name, created_at FROM media WHERE r2_key = ?", media.key).one();
      return apiJson({ ...row, trim_start_ms: null, trim_end_ms: null,
        url: `/media/${encodeURIComponent(media.key)}`, used_by: [] }, 201);
    });
  }

  private async updateMedia(id: number, value: Record<string, unknown>, actor: ChangeActor): Promise<Response> {
    const result = updateRecordedMedia(this.changeContext(), id, value, actor, Date.now());
    if (!result.ok) return result.status === 404 ? apiError(result.error, 404) : apiValidation(result.fields);
    if (result.trimChanged) await this.nextWake();
    return apiJson(result.media);
  }

  private async deleteMedia(id: number, value: Record<string, unknown>, actor: ChangeActor): Promise<Response> {
    if (Object.keys(value).length > 0) return apiValidation([{ field: Object.keys(value)[0]!, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<{ r2_key: string; pending_deletion: number }>(
      "SELECT r2_key, pending_deletion FROM media WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("media_not_found", 404);
    if (row.r2_key.startsWith("default/")) return apiError("system_media_protected", 403);
    if (row.pending_deletion === 1) return apiError("media_delete_pending", 409);
    const usedBy = mediaReferences(this.changeContext()).get(id) ?? [];
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    trashRecordedMedia(this.changeContext(), id, actor, Date.now());
    await this.nextWake();
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private async changeTrash(request: Request, id: number, action: "restore" | "purge", actor: ChangeActor): Promise<Response> {
    const parsed = await readApiJson(request, 1_024);
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const unknown = Object.keys(parsed.value).find((key) => action !== "purge" || key !== "trashed_at");
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const { trashed_at: trashedAt } = parsed.value;
    if (action === "purge" && !(Number.isSafeInteger(trashedAt) && (trashedAt as number) > 0)) {
      return apiValidation([{ field: "trashed_at", code: trashedAt === undefined ? "required" : "range" }]);
    }
    // Only the later version deletes files, so an emptied medium would be neither restorable nor gone.
    if (action === "purge" && runsOnNewerSchema(this.changeContext())) return apiError("delete_locked", 503);
    let confirmed: ChangeActor;
    try {
      // The last `await` before the transaction: the body has been read, nothing can take the role away unnoticed.
      confirmed = await confirmActor(this.env, this.directoryChannelId() ?? "", actor, sessionEpochOf(request),
        action === "purge" ? ["owner", "admin"] : ["owner", "manager", "admin"]);
    } catch (error) {
      if (error instanceof AuthorizationError) return apiError(error.code, error.status);
      throw error;
    }
    const changes = this.changeContext();
    const isChanged = action === "purge" ? purgeRecordedMedia(changes, id, trashedAt as number, confirmed, Date.now())
      : restoreRecordedMedia(changes, id, confirmed, Date.now());
    if (!isChanged) return apiError("media_not_in_trash", 409);
    await this.nextWake();
    if (action === "purge") return new Response(null, { status: 204, headers: noStoreHeaders() });
    const references = mediaReferences(this.changeContext());
    const { r2_key, ...row } = this.ctx.storage.sql.exec<{ id: number; r2_key: string; kind: string; mime: string; bytes: number;
      duration_ms: number | null; width: number | null; height: number | null; name: string; created_at: number;
      trim_start_ms: number | null; trim_end_ms: number | null }>(
      `SELECT id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at, trim_start_ms, trim_end_ms
       FROM media WHERE id = ?`, id).one();
    return apiJson({ ...row, url: `/media/${encodeURIComponent(r2_key)}`, used_by: references.get(id) ?? [] });
  }

  async trashedMediaKey(mediaId: number): Promise<string | null> {
    return trashedMediaKey(this.changeContext(), mediaId, Date.now());
  }

  /** The entry for a role the Worker has just given or taken away. */
  recordMemberChange(change: MemberChange, actor: ChangeActor): { ok: boolean; error?: string } {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    const changes = this.changeContext();
    return this.tryRecordedChange(changes, () => recordMember(changes, change, actor, Date.now())) ?? { ok: true };
  }

  async listWebhookTargets(): Promise<Array<{ target_id: string; name: string; host: string }>> {
    return this.readWebhookTargetRows().map(({ id, name, host }) => ({ target_id: id, name, host }));
  }

  async addWebhookTarget(name: string, rawUrl: string, actor: ChangeActor):
      Promise<{ ok: boolean; targetId?: string; error?: string }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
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
      const changes = this.changeContext();
      const refused = this.tryRecordedChange(changes, () => {
        const current = this.readWebhookTargetRows();
        if (current.length >= 20) return;
        current.push({ id, name: name.trim(), host, kid: key.kid, ...envelope });
        this.writeKv("webhook_targets", JSON.stringify(current));
        recordNamed(changes, { kind: "webhook_target", key: id, name: name.trim(), summary: { host }, action: "create", actor,
          now: Date.now() });
        result = { ok: true, targetId: id };
      });
      if (refused) return refused;
    } catch { return { ok: false, error: "webhook_target_unavailable" }; }
    return result;
  }

  deleteWebhookTarget(id: string, actor: ChangeActor): { ok: boolean; error?: string } {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    const targets = this.readWebhookTargetRows();
    const removed = targets.find((target) => target.id === id);
    if (!removed) return { ok: false, error: "webhook_target_not_found" };
    if (this.webhookTargetIsReferenced(id)) return { ok: false, error: "webhook_target_in_use" };
    const changes = this.changeContext();
    return this.tryRecordedChange(changes, () => {
      this.writeKv("webhook_targets", JSON.stringify(targets.filter((target) => target.id !== id)));
      recordNamed(changes, { kind: "webhook_target", key: id, name: removed.name, summary: { host: removed.host },
        action: "delete", actor, now: Date.now() });
    }) ?? { ok: true };
  }

  async listCounters(): Promise<Array<{ name: string; label: string; value: number; goal: number | null }>> {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter ORDER BY name"
    ).toArray();
  }

  async createCounter(label: string, actor: ChangeActor): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    const cleanedLabel = typeof label === "string" ? label.trim() : "";
    if (cleanedLabel.length < 1 || cleanedLabel.length > 50) return { ok: false, error: "invalid_counter" };
    const base = slugCounterLabel(cleanedLabel);
    let name = "";
    let labelTaken = false;
    const changes = this.changeContext();
    const refused = this.tryRecordedChange(changes, () => {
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
        const now = Date.now();
        changeElement(changes, { kind: "counter", key: name, actor, now }, () => this.ctx.storage.sql.exec(
          "INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)", name, cleanedLabel, now));
        break;
      }
    });
    if (refused) return refused;
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (!name) return { ok: false, error: "counter_limit" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  /** A caller that names the generation it saw changes nothing on a counter an import has replaced since. */
  private counterWasReplaced(generation: number | undefined): boolean {
    return generation !== undefined && generation !== this.counterGeneration();
  }

  async updateCounter(name: string, input: { label?: string; goal?: number | null }, actor: ChangeActor,
    generation?: number): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    if (!isCounterName(name) || (input.label !== undefined &&
        (typeof input.label !== "string" || input.label.trim().length < 1 || input.label.length > 50)) ||
        (input.goal !== undefined && input.goal !== null &&
          (!Number.isSafeInteger(input.goal) || input.goal < 1 || input.goal > 1_000_000_000))) {
      return { ok: false, error: "invalid_counter" };
    }
    if (this.counterWasReplaced(generation)) return { ok: false, error: "counter_replaced" };
    const label = input.label?.trim();
    let labelTaken = false;
    let nameReserved = false;
    const changes = this.changeContext();
    const refused = this.tryRecordedChange(changes, () => {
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
      const now = Date.now();
      changeElement(changes, { kind: "counter", key: name, actor, now }, () => this.ctx.storage.sql.exec(
        `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, ?, ?)
         ON CONFLICT(name) DO UPDATE SET label = COALESCE(?, counter.label),
           goal = CASE WHEN ? = 1 THEN ? ELSE counter.goal END, updated_at = excluded.updated_at`,
        name, nextLabel, input.goal ?? null, now,
        label ?? null, input.goal !== undefined ? 1 : 0, input.goal ?? null
      ));
    });
    if (refused) return refused;
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (nameReserved) return { ok: false, error: "counter_not_found" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  async patchCounter(name: string, input: { label?: string; goal?: number | null }, actor: ChangeActor,
    generation?: number): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    return this.updateCounter(name, input, actor, generation);
  }

  resetCounter(name: string, actor: ChangeActor, generation?: number): { ok: boolean;
    counter?: { name: string; label: string; value: number; goal: number | null }; error?: string } {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (this.counterWasReplaced(generation)) return { ok: false, error: "counter_replaced" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    const changes = this.changeContext();
    const change = { kind: "counter", key: name, action: "reset", actor, now: Date.now() } as const;
    const refused = this.tryRecordedChange(changes, () => changeElement(changes, change, () => {
      this.ctx.storage.sql.exec("UPDATE counter SET value = 0, updated_at = ? WHERE name = ?", change.now, name);
    }));
    if (refused) return refused;
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  /** Goes up when an import replaces the counters: a counter of the same name is another one from then on. */
  counterGeneration(): number {
    return Number(this.readKv("counter_generation") ?? 0);
  }

  async setCounterValue(name: string, change: CounterChange, actor: ChangeActor,
    epoch: number | null): Promise<CounterValueResult> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    try {
      // The last `await` before the transaction, see `changeTrash`.
      actor = await confirmActor(this.env, this.readKv("channel_id") ?? "", actor, epoch, ["owner", "manager", "admin"]);
    } catch (error) {
      if (error instanceof AuthorizationError) return { ok: false, error: error.code };
      throw error;
    }
    const changes = this.changeContext();
    const entry = { kind: "counter", key: name, action: "set_value", actor, now: Date.now() } as const;
    return changeCounterValue({ sql: this.ctx.storage.sql, readCounter: (counter) => this.readCounter(counter),
      generation: () => this.counterGeneration(), broadcast: (counter) => this.broadcastCounter(counter),
      record: (apply) => this.tryRecordedChange(changes, () => changeElement(changes, entry, apply)) }, name, change);
  }

  deleteCounter(name: string, actor: ChangeActor, generation?: number):
    { ok: boolean; error?: string; rules?: string[] } {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    const changes = this.changeContext();
    if (runsOnNewerSchema(changes)) return { ok: false, error: "delete_locked" };
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (this.counterWasReplaced(generation)) return { ok: false, error: "counter_replaced" };
    let error: string | undefined;
    let rules: string[] = [];
    const refused = this.tryRecordedChange(changes, () => {
      if (!this.readCounter(name)) {
        error = "counter_not_found";
        return;
      }
      rules = this.counterRules(name);
      if (rules.length > 0 || this.pendingEventReferencesCounter(name)) {
        error = "counter_in_use";
        return;
      }
      changeElement(changes, { kind: "counter", key: name, actor, now: Date.now() }, () => {
        this.reserveCounterName(name);
        this.ctx.storage.sql.exec("DELETE FROM counter WHERE name = ?", name);
      });
    });
    if (refused) return refused;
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
    return eventsUsingCounters(this.ctx.storage, new Set([name])).length > 0;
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
    reserveCounterNames(this.changeContext(), [name]);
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

  async exportConfig(): Promise<{ status: number; json: string }> {
    const result = buildExport(this.configTransferContext());
    return { status: result.status, json: JSON.stringify(result.body) };
  }

  async importConfig(body: unknown, allowMissing: AllowMissing, actor: ChangeActor): Promise<{ status: number; json: string }> {
    if (!isChangeActor(actor)) return { status: 500, json: JSON.stringify({ error: ACTOR_MISSING.error }) };
    const result = applyImport(this.configTransferContext(), body, allowMissing, actor);
    if (result.status === 200) {
      // In this order, as after a restore.
      await this.refreshOverlayTokens();
      await this.nextWake();
    }
    return { status: result.status, json: JSON.stringify(result.body) };
  }

  /** `POST /changes/restore/plan`: only reads. `chat` is what the Worker asked the `DirectoryObject` right before. */
  async planRestore(request: unknown, chat: ChatSlotState): Promise<{ status: number; json: string; usesChatSlot: boolean }> {
    const planned = planRestore(this.restoreContext(), request, reliableChatSlot(this.chatActivationContext(), chat), Date.now());
    return planned.ok ? { status: 200, json: JSON.stringify(planned.plan), usesChatSlot: usesChatSlot(planned.steps) }
      : { status: planned.status, json: JSON.stringify({ error: planned.error }), usesChatSlot: false };
  }

  /** `POST /changes/restore`. */
  async applyRestore(input: ApplyRestoreInput): Promise<{ status: number; json: string }> {
    const answer = await applyRestore({
      ...this.restoreContext(), ...this.chatActivationContext(),
      confirm: (actor, session) => confirmActor(this.env, this.directoryChannelId() ?? "", actor,
        actor.id === session.uid ? session.epoch : null, ["owner", "manager", "admin"]),
      sceneSize: () => this.sceneSize(),
      bumpTopfiOverlayVersion: () => { this.bumpTopfiOverlayConfigVersion(); },
      notifyTopfiOverlay: () => this.notifyTopfiOverlayConfigChanged(),
      applySubscriptionCoverageChange: (now, update) => this.applySubscriptionCoverageChange(now, update),
      broadcastCounter: (name) => {
        const counter = this.readCounter(name);
        if (counter) this.broadcastCounter(counter);
      },
      broadcastCounterRemoved: (name) => this.broadcastCounterRemoved(name),
      shownWidgets: () => shownWidgets(this.widgetContext()),
      notifyWidgets: () => { this.notifyWidgets(); }
    }, input);
    if (answer.status === 200) {
      // Before the wake: an alert only waits for scenes that have their token.
      await this.refreshOverlayTokens();
      await this.nextWake();
    }
    return { status: answer.status, json: JSON.stringify(answer.body) };
  }

  /**
   * The slot for the restore with this id is committed, says the Worker. Switches its rules on if the directory agrees, and
   * returns the answer to the restore as it is now; null if there is no such restore.
   */
  async confirmRestoredChatRules(operationId: string): Promise<string | null> {
    const ctx = this.chatActivationContext();
    const channelId = this.readKv("channel_id");
    if (channelId) await confirmChatRules(ctx, this.env.DIRECTORY.getByName("directory"), channelId, operationId);
    await this.nextWake();
    const answer = readRestoreResponse(ctx, operationId);
    return answer && JSON.stringify(answer);
  }

  protected widgetContext(): WidgetContext {
    return { ...this.changeContext(), isSuspended: () => this.isSuspended(),
      widgetSockets: () => this.getWebSockets("overlay"),
      overlayOwner: (overlay) => this.findOwner("overlay", overlay), sceneSize: () => this.sceneSize(),
      mediaUrl: (id, overlay) => readImageUrl(this.ctx.storage.sql, id, this.overlayMediaToken(overlay)),
      send, testMode: this.actionEnvironment().TEST_MODE === "1", isActivated: () => this.isActivated(),
      syncStatus: () => this.getEventSubSyncStatus(),
      enabledTypes: () => Object.values(this.getEventSubState().enabledTypesById ?? {}),
      runtime: this.widgetRuntime, blockTerms: () => this.blockTerms() };
  }

  protected tapChat(event: Record<string, unknown>, messageId: string, sentAt: number | null, now: number): void {
    try {
      // What is remembered comes first: without a widget a message must cost nothing, not even the question for the version.
      if (!(this.widgetChatWanted ?? this.widgetsWantChat())) return;
      tapChat({ ...this.widgetContext(), channelId: () => this.readKv("channel_id"),
        isBlocked: (actor) => this.isBlockedActor(actor),
        wake: () => this.trackBackgroundWork(this.nextWake(now)) }, event, messageId, sentAt, now);
    } catch (error) {
      console.error(`widget_chat_tap_failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  protected moderateChat(type: ChatModerationType, event: Record<string, unknown>, sentAt: number, now: number): void {
    try {
      if (this.widgetsWantChat()) moderateChat(this.widgetContext(), type, event, sentAt, now);
    } catch (error) {
      console.error(`widget_moderation_failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  /** Tells every open page which widgets are shown in its scene. */
  protected notifyWidgets(): void {
    sendWidgets(this.widgetContext());
  }

  private restoreContext(): ChangeContext & Omit<RestoreContext, "now"> {
    return { ...this.changeContext(), webhookTargets: () => this.readWebhookTargetRows(),
      validateSettings: (value) => !(this.prepareSettingsConfig({ ...value,
        expected_revision: Number(this.readKv("settings_revision") ?? 1) }) instanceof Response),
      widgetKindUsable: (kind) => widgetKindUsable(kind, this.widgetContext().testMode) };
  }

  private configTransferContext(): ConfigTransferContext {
    return {
      ...this.chatActivationContext(),
      readRules: () => this.readRules(null),
      readWebhookTargets: () => this.readWebhookTargetRows(),
      blockTerms: () => this.blockTerms(),
      references: this.references(),
      prepareSettings: (value) => {
        const settings = this.prepareSettingsConfig(value);
        return settings instanceof Response ? null : settings;
      },
      applySubscriptionCoverageChange: (now, update) => this.applySubscriptionCoverageChange(now, update),
      broadcastCounter: (counter) => this.broadcastCounter(counter),
      broadcastCounterRemoved: (name) => this.broadcastCounterRemoved(name),
      testMode: this.widgetContext().testMode,
      shownWidgets: () => shownWidgets(this.widgetContext()),
      notifyWidgets: () => { this.notifyWidgets(); },
      sceneSize: () => this.sceneSize(),
      bumpTopfiOverlayVersion: () => { this.bumpTopfiOverlayConfigVersion(); },
      notifyTopfiOverlay: () => this.notifyTopfiOverlayConfigChanged()
    };
  }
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
    return amount ? `${amount} ${placeholders.amount === 1 ? "Sub" : "Subs"}` : "Verschenkte Subs";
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

interface HelixUserRecord { id: string; login: string; display_name: string }

function isHelixUserRecord(value: unknown): value is HelixUserRecord {
  return isRecord(value) && isTwitchId(value.id) && typeof value.login === "string" && isLogin(value.login) &&
    typeof value.display_name === "string" && isDisplayName(value.display_name);
}
