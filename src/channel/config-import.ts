import { RULE_EVENT_TYPES, type Rule, type RuleConditions, type RuleEventType } from "../shared/types";
import {
  validateWidgetPlace, WIDGET_LIMIT, WIDGET_NAME_MAX, WIDGET_OVERLAY_MAX, WIDGET_PLACE_LIMIT, widgetKindInfo,
  type WidgetKindInfo, type WidgetPlace
} from "../shared/widgets";
import { DEFAULT_GOOGLE_TTS_VOICE, isGoogleTtsVoice } from "../shared/voice";
import { stripInertMedia } from "../shared/compose";
import { deriveVideoAnchors } from "../shared/voice-parts";
import { ruleNeedsRemote, validateRule } from "../rules";
import { isCounterName } from "../actions/counter";
import {
  isRecord, parseJson, isTwitchId, isListName, isLogin, isDisplayName, validateAlertName
} from "./helpers";
import { ALERT_LIMIT, USER_LIST_LIMIT, LIST_MEMBER_LIMIT } from "./constants";
import { followRuleNeeds, ruleNeeds, type RuleNeedsContext } from "./changes/chat-activation";
import { runsOnNewerSchema, type ChangeContext } from "./changes/context";
import { importElements, minimumImportBytes } from "./changes/import";
import { validateAlertDocument, validateRuleReferences, type ReferenceLookup } from "./changes/lookup";
import { ChangeLogError, changeErrorStatus, recordChange, requireProtectedRoom } from "./changes/record";
import { widgetMedia } from "./changes/references";
import { nextRestoredRevision, raiseRevisionHighWater } from "./changes/revision";
import type { ChangeActor } from "../shared/changes";
import {
  docMediaIds, EXPORT_FORMAT, EXPORT_KEYS, EXPORT_VERSION, mapRuleActions, remapDocMedia, type TransferResult,
  remapPersonalMedia, remapWidgetMedia
} from "./config-transfer";
import { clearWidgetLive } from "./widgets/live";
import { decodeWidgetSettings, encodeWidgetSettings, fieldsWithoutImage, widgetKindUsable } from "./widgets/store";

type CounterState = { name: string; label: string; value: number; goal: number | null };

/** What export and import need of a channel. */
export interface ConfigTransferContext extends ChangeContext, RuleNeedsContext {
  readRules(): Rule[];
  readWebhookTargets(): Array<{ id: string; name: string }>;
  blockTerms(): string[];
  /** Asks the tables, so within the import it finds what the import has written so far. */
  references: ReferenceLookup;
  /** Checks settings like the settings route; null if it would refuse them. `save` writes, `announce` tells the overlays. */
  prepareSettings(value: Record<string, unknown>): { save(): void; announce(): void } | null;
  applySubscriptionCoverageChange(now: number, update: () => void): void;
  invalidateRuleCache(): void;
  broadcastCounter(counter: CounterState): void;
  broadcastCounterRemoved(name: string): void;
  /** See `WidgetContext`. */
  testMode: boolean;
  /** What the overlays show of the widgets, as a text to compare; null if no widget is shown. */
  shownWidgets(): string | null;
  /** Every overlay gets the widgets that are shown now. */
  notifyWidgets(): void;
  wake(): void;
}

const RULE_EXPORT_KEYS = ["id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s",
  "cooldown_scope", "priority", "is_fallback", "is_legacy_fallback", "include_gifts", "always_actions", "choices",
  "tts_user_text"];
const WIDGET_EXPORT_KEYS = ["kind", "name", "settings", "places"];

interface ImportedWidget {
  path: string;
  info: WidgetKindInfo;
  name: string;
  settings: Record<string, unknown>;
  places: Array<WidgetPlace & { overlay: string }>;
}

/** Aborts the import transaction; the fields tell what was wrong. */
class ImportAbort extends Error {
  constructor(readonly fields: Array<{ field: string; code: string }>) { super("import_aborted"); }
}

/**
 * Backup of the channel configuration. No secrets (Topfi credentials, webhook URLs, tokens), no files, no event
 * log, queue, statistics, sessions or members. Webhook targets and media appear only as references.
 */
export function buildExport(ctx: ConfigTransferContext): TransferResult {
  if (ctx.readKv("seeded") !== "true") return { status: 409, body: { error: "channel_not_activated" } };
  const sql = ctx.sql;
  const config = parseJson(ctx.readKv("config"));
  const settings: Record<string, unknown> = {};
  if (isRecord(config)) {
    for (const key of ["alert_box", "timezone", "follow_wave", "scene_bg", "platform_gift_user_id",
      "suppress_anonymous_gifts", "queue_max", "chat_global_cap_per_min"]) if (config[key] !== undefined) settings[key] = config[key];
  }
  const voice = parseJson(ctx.readKv("voice_default"));
  settings.block_terms = ctx.blockTerms();
  settings.voice = isRecord(voice) && isGoogleTtsVoice(voice.voice) ? voice.voice : DEFAULT_GOOGLE_TTS_VOICE;
  const lists = sql.exec<{ id: number; name: string; system: number }>(
    "SELECT id, name, system FROM user_list ORDER BY id").toArray().map((list) => ({
    id: list.id, name: list.name, system: list.system === 1,
    members: sql.exec<{ user_id: string; login: string; display_name: string }>(
      "SELECT user_id, login, display_name FROM list_member WHERE list_id = ? ORDER BY user_id", list.id).toArray()
  }));
  const widgets = sql.exec<{ id: number; kind: string; name: string; settings: string }>(
    "SELECT id, kind, name, settings FROM widget ORDER BY id").toArray().map((widget) => ({
    kind: widget.kind, name: widget.name, settings: decodeWidgetSettings(widget.settings)?.settings ?? {},
    places: sql.exec("SELECT overlay, x, y, sw FROM widget_place WHERE widget_id = ? ORDER BY overlay", widget.id).toArray()
  }));
  return { status: 200, body: {
    format: EXPORT_FORMAT, version: EXPORT_VERSION,
    rules: ctx.readRules().map((rule) => ({
      id: rule.id, event_type: rule.event_type, position: rule.position, enabled: rule.enabled, name: rule.name,
      conditions: rule.conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
      cooldown_scope: rule.cooldown_scope, priority: rule.priority, is_fallback: rule.is_fallback,
      is_legacy_fallback: rule.is_legacy_fallback, include_gifts: rule.include_gifts,
      always_actions: rule.always_actions, choices: rule.choices, tts_user_text: rule.tts_user_text
    })),
    alerts: sql.exec<{ id: number; name: string; doc: string }>("SELECT id, name, doc FROM alert ORDER BY id")
      .toArray().map((alert) => ({ id: alert.id, name: alert.name, doc: stripInertMedia(parseJson(alert.doc)) })),
    lists,
    counters: sql.exec("SELECT name, label, value, goal FROM counter ORDER BY name").toArray(),
    webhook_targets: ctx.readWebhookTargets().map((target) => ({ id: target.id, name: target.name })),
    media: sql.exec("SELECT id, name, kind, mime, bytes FROM media WHERE pending_deletion = 0 ORDER BY id").toArray(),
    ...(widgets.length > 0 ? { widgets } : {}),
    settings
  } };
}

/**
 * Replaces the configuration with an export. Everything is validated with the validators of the normal API and
 * written in one transaction, together with one entry in the history that keeps all it replaces; any error leaves the
 * channel untouched, also a history without room for that. Media and webhook targets are matched in
 * this channel (media by name, kind and size; targets by name). References without a match reject the import
 * with a list, unless `allowMissing` is set: then the sound of an alert is cleared, layers with such a media and
 * webhook actions are dropped, and an item of a widget keeps only its text.
 */
/**
 * `true` allows whatever is missing. A caller that names what it confirmed (comma separated export ids) is asked again
 * if anything else is missing by now.
 */
export type AllowMissing = boolean | { media: string | null; webhooks: string | null };

export function applyImport(ctx: ConfigTransferContext, body: unknown,
  allowMissing: AllowMissing, actor: ChangeActor): TransferResult {
  const fail = (error: string, status: number, extra: Record<string, unknown> = {}): TransferResult =>
    ({ status, body: { error, ...extra } });
  if (runsOnNewerSchema(ctx)) return fail("delete_locked", 503);
  if (!isRecord(body)) return fail("invalid_export", 400);
  if (body.format !== EXPORT_FORMAT) return fail("unsupported_format", 400);
  if (body.version !== EXPORT_VERSION) return fail("unsupported_version", 400, { supported: [EXPORT_VERSION] });
  const unknownKey = Object.keys(body).find((key) => !(EXPORT_KEYS as readonly string[]).includes(key));
  if (unknownKey) return fail("validation_failed", 400, { fields: [{ field: unknownKey, code: "unknown_key" }] });
  if (ctx.readKv("seeded") !== "true") return fail("channel_not_activated", 409);
  const sql = ctx.sql;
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
  // An export without widgets does not have the key. It replaces everything all the same.
  const widgetsInput = body.widgets === undefined ? [] : section("widgets");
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
  const targetWebhooks = ctx.readWebhookTargets();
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
    const doc = deriveVideoAnchors(remapDocMedia(item.doc, mediaMap));
    const validation = validateAlertDocument(ctx.references, doc);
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

  const widgetImages: number[] = [];
  const widgets = readWidgetSection(widgetsInput, ctx.testMode, (field, code) => { errors.push({ field, code }); }).map((widget) => {
    const { path, info: { kind }, settings } = widget;
    widgetImages.push(...widgetMedia(kind, settings));
    // A missing one is asked about below. One that is there and no image is a mistake in the file.
    const kindOf = (id: number): string | null => mediaMap.has(id) ? ctx.references.mediaKind(mediaMap.get(id)!) : "image";
    for (const field of fieldsWithoutImage(kind, settings, kindOf)) errors.push({ field: `${path}.settings.${field}`, code: "media_kind" });
    return { ...widget, settings: remapWidgetMedia(kind, settings, mediaMap) };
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
  const tableMedia: number[] = [];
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
    const errorsBefore = errors.length;
    for (const issue of validateRule(draft, type)) errors.push({ field: `${path}.${issue.field}`, code: issue.code });
    if (errors.length === errorsBefore) tableMedia.push(...remapPersonalMedia(draft.conditions, mediaMap));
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
    ...(backgroundMedia === null ? [] : [backgroundMedia]), ...widgetImages]);
  for (const id of tableMedia) referencedMedia.add(id);
  const missingMedia = [...referencedMedia].filter((id) => !mediaMap.has(id)).sort((a, b) => a - b)
    .map((id) => ({ id, name: exportedMedia.get(id)?.name ?? null, kind: exportedMedia.get(id)?.kind ?? null,
      bytes: exportedMedia.get(id)?.bytes ?? null }));
  const missing = { missing_media: missingMedia, missing_webhook_targets: [...missingWebhooks.values()] };
  if (errors.length > 0) return fail("validation_failed", 400, { fields: errors.slice(0, 100), ...missing });
  const unconfirmed = (list: string | null, ids: Array<number | string>): boolean =>
    list !== null && ids.some((id) => !list.split(",").includes(String(id)));
  if (allowMissing === false ? missingMedia.length > 0 || missingWebhooks.size > 0
    : allowMissing !== true && (unconfirmed(allowMissing.media, missingMedia.map((item) => item.id)) ||
      unconfirmed(allowMissing.webhooks, [...missingWebhooks.keys()]))) {
    return fail("missing_references", 409, missing);
  }

  const now = Date.now();
  const needsBefore = ruleNeeds(ctx);
  const removedCounters = ctx.sql.exec<{ name: string }>("SELECT name FROM counter").toArray()
    .map((row) => row.name).filter((name) => !counterNames.has(name));
  const shownBefore = ctx.shownWidgets();
  let announceSettings = (): void => undefined;
  const replace = (): void => {
    const abort = (fields: Array<{ field: string; code: string }>): never => { throw new ImportAbort(fields); };
    const alertMap = new Map<number, number>();
    raiseRevisionHighWater(ctx, sql.exec<{ revision: number }>(`SELECT MAX(revision) AS revision FROM (
      SELECT revision FROM alert UNION ALL SELECT revision FROM rule UNION ALL SELECT revision FROM user_list
      UNION ALL SELECT revision FROM widget)`)
      .one().revision);
    // A new record can get the id of an old one. No editor may take it for that one, whatever revision it knows.
    const revision = nextRestoredRevision(ctx);
    sql.exec("DELETE FROM alert");
    for (const alert of alerts) {
      sql.exec("INSERT INTO alert (name, doc, updated_at, record_id, revision) VALUES (?, ?, ?, ?, ?)",
        alert.name, JSON.stringify(alert.doc), now, crypto.randomUUID(), revision);
      alertMap.set(alert.id, sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id);
    }
    const listMap = new Map<number, number>();
    // Who stays on a system list keeps the time of joining: the history names only those who changed.
    const joined = new Map(sql.exec<{ user_id: string; list_id: number; login: string; display_name: string; added_at: number }>(
      `SELECT user_id, list_id, login, display_name, added_at FROM list_member
       WHERE list_id IN (SELECT id FROM user_list WHERE system = 1)`).toArray().map((member) =>
      [JSON.stringify([member.list_id, member.user_id, member.login, member.display_name]), member.added_at]));
    sql.exec("DELETE FROM list_member");
    sql.exec("DELETE FROM user_list WHERE system = 0");
    // Also a system list the export does not contain has just lost its members.
    sql.exec("UPDATE user_list SET revision = revision + 1 WHERE system = 1");
    for (const list of lists) {
      if (list.system) {
        const row = sql.exec<{ id: number }>("SELECT id FROM user_list WHERE system = 1 AND name = ?", list.name)
          .toArray()[0];
        if (!row) abort([{ field: "lists", code: "system_list_unknown" }]);
        listMap.set(list.id, row!.id);
      } else {
        sql.exec("INSERT INTO user_list (name, system, record_id, revision) VALUES (?, 0, ?, ?)",
          list.name, crypto.randomUUID(), revision);
        listMap.set(list.id, sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id);
      }
      for (const member of list.members) sql.exec(
        "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
        member.user_id, listMap.get(list.id)!, member.login, member.display_name,
        joined.get(JSON.stringify([listMap.get(list.id), member.user_id, member.login, member.display_name])) ?? now);
    }
    ctx.writeKv("counter_generation", String(Number(ctx.readKv("counter_generation") ?? 0) + 1));
    sql.exec("DELETE FROM counter");
    for (const counter of counters) sql.exec(
      "INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, ?, ?)",
      counter.name, counter.label, counter.value, counter.goal, now);
    const tombstones = parseJson(ctx.readKv("counter_name_tombstones"));
    if (Array.isArray(tombstones)) ctx.writeKv("counter_name_tombstones",
      JSON.stringify(tombstones.filter((name) => !counterNames.has(name as string))));
    clearWidgetLive(ctx);
    sql.exec("DELETE FROM widget_place");
    sql.exec("DELETE FROM widget");
    for (const { info, name, settings, places } of widgets) {
      const { id } = sql.exec<{ id: number }>(
        "INSERT INTO widget (record_id, kind, name, settings, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        crypto.randomUUID(), info.kind, name, encodeWidgetSettings(info, settings), revision, now).one();
      for (const { overlay, x, y, sw } of places) {
        sql.exec("INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, ?, ?, ?)", id, overlay, x, y, sw);
      }
    }
    const settings = ctx.prepareSettings({ ...configInput,
      expected_revision: Number(ctx.readKv("settings_revision") ?? 1) });
    if (!settings) return abort([{ field: "settings", code: "invalid" }]);
    settings.save();
    announceSettings = () => { settings.announce(); };
    if (voice !== undefined) ctx.writeKv("voice_default", JSON.stringify({ provider: "google", voice }));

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
      const referenceError = validateRuleReferences(ctx.references, conditions, draft.always_actions, draft.choices);
      if (referenceError) issues.push({ field: `${rule.path}.${referenceError.field}`, code: referenceError.code });
      if (issues.length > 0) abort(issues);
      const position = next.get(rule.type) ?? 0;
      next.set(rule.type, position + 1);
      sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, is_legacy_fallback, always_actions, choices, needs_remote,
           tts_user_text, updated_at, record_id, include_gifts, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rule.type, position, draft.enabled === false ? 0 : 1, String(draft.name).trim(), JSON.stringify(conditions),
        typeof draft.text_override === "string" ? draft.text_override : null, draft.cooldown_s, draft.cooldown_scope,
        draft.priority, draft.is_fallback === true ? 1 : 0, draft.is_legacy_fallback === true ? 1 : 0,
        JSON.stringify(draft.always_actions), JSON.stringify(draft.choices),
        ruleNeedsRemote(rule.type, conditions) ? 1 : 0,
        draft.tts_user_text === true ? 1 : draft.tts_user_text === false ? 0 : null, now, crypto.randomUUID(),
        draft.include_gifts === true ? 1 : 0, revision);
    }
  };
  try {
    // The outermost transaction, so that what follows from another coverage happens only if the import is kept.
    ctx.applySubscriptionCoverageChange(now, () => {
      requireProtectedRoom(ctx, minimumImportBytes(ctx));
      recordChange(ctx, { actor, action: "import", now, elements: importElements(ctx, replace) });
    });
  } catch (error) {
    if (error instanceof ImportAbort) return fail("validation_failed", 400, { fields: error.fields, ...missing });
    if (error instanceof ChangeLogError) return fail(error.code, changeErrorStatus(error));
    throw error;
  }
  announceSettings();
  ctx.invalidateRuleCache();
  followRuleNeeds(ctx, needsBefore);
  for (const name of removedCounters) ctx.broadcastCounterRemoved(name);
  for (const counter of counters) ctx.broadcastCounter(counter);
  // For another size of the scene `announceSettings` sent nothing: no widget is shown any more.
  if (ctx.shownWidgets() !== shownBefore) ctx.notifyWidgets();
  ctx.wake();
  return { status: 200, body: { ok: true, imported: { rules: rules.length, alerts: alerts.length, lists: lists.length,
    counters: counters.length, widgets: widgets.length }, ...missing } };
}

/** The widgets of an export, checked like those of the widget routes. The result only counts if nothing was reported. */
function readWidgetSection(input: readonly unknown[], testMode: boolean,
  report: (field: string, code: string) => void): ImportedWidget[] {
  if (input.length > WIDGET_LIMIT) report("widgets", "widget_limit");
  const names = new Set<string>();
  const kinds = new Map<string, number>();
  return input.flatMap((item, index) => {
    const path = `widgets[${String(index)}]`;
    if (!isRecord(item)) {
      report(path, "shape");
      return [];
    }
    const unknownKey = Object.keys(item).find((key) => !WIDGET_EXPORT_KEYS.includes(key));
    if (unknownKey !== undefined) report(`${path}.${unknownKey}`, "unknown_key");

    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name.length === 0 || name.length > WIDGET_NAME_MAX) report(`${path}.name`, "text");
    else if (names.has(name)) report(`${path}.name`, "duplicate");
    names.add(name);

    const places = readPlaceSection(item.places, `${path}.places`, report);
    const info = typeof item.kind === "string" ? widgetKindInfo(item.kind) : null;
    if (!info) {
      report(`${path}.kind`, "widget_kind_unknown");
      return [];
    }
    if (!widgetKindUsable(info.kind, testMode)) report(`${path}.kind`, "widget_kind_unavailable");
    else if ((kinds.get(info.kind) ?? 0) >= info.max) report(`${path}.kind`, info.max > 1 ? "widget_kind_limit" : "widget_kind_taken");
    kinds.set(info.kind, (kinds.get(info.kind) ?? 0) + 1);

    if (!isRecord(item.settings)) {
      report(`${path}.settings`, "object_required");
      return [];
    }
    const checked = info.validate(item.settings);
    if (!checked.ok) {
      for (const { field, code } of checked.fields) report(`${path}.settings.${field}`, code);
      return [];
    }
    return [{ path, info, name, settings: checked.settings, places }];
  });
}

/** One place for each overlay, not more than `WIDGET_PLACE_LIMIT`, and always one for `main`. */
function readPlaceSection(input: unknown, path: string, report: (field: string, code: string) => void): ImportedWidget["places"] {
  if (!Array.isArray(input)) {
    report(path, "array_required");
    return [];
  }
  if (input.length > WIDGET_PLACE_LIMIT) {
    report(path, "place_limit");
    return [];
  }
  const overlays = new Set<string>();
  const places = input.flatMap((item: unknown, index): ImportedWidget["places"] => {
    const { overlay, ...rest } = isRecord(item) ? item : {};
    if (typeof overlay !== "string" || overlay.length === 0 || overlay.length > WIDGET_OVERLAY_MAX) {
      report(`${path}[${String(index)}].overlay`, "text");
      return [];
    }
    if (overlays.has(overlay)) report(`${path}[${String(index)}].overlay`, "duplicate");
    overlays.add(overlay);
    const place = validateWidgetPlace(rest);
    if (!place) report(`${path}[${String(index)}]`, "range");
    return place ? [{ overlay, ...place }] : [];
  });
  if (!overlays.has("main")) report(path, "main_required");
  return places;
}
