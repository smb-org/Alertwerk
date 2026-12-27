import type { ChatSlotState, RestoreChatRule } from "../../shared/changes";
import { ruleCanHaveChatOutput } from "../../shared/chat-output";
import { EVENTSUB_RECONCILE_DELAYS } from "../constants";
import { eventSubTypesChanged, isRecord, parseJson } from "../helpers";
import { systemActor } from "./actor";
import type { ChangeContext } from "./context";
import { recordChange, recording } from "./record";
import { readElementState } from "./state";
import type { RuleColumns } from "./steps";

// A restored rule for chat stays off and carries a note (`rule.activation_*`) until the directory has committed the slot of
// the channel. The note names its restore and counts only for the revision it was written with: whoever saves the rule ends
// it. While it counts, the rule is a demand for the slot, or the reconciliation would give the slot away again.

export const CHAT_EVENT_TYPE = "channel.chat.message";
/** `[{ operation_id, attempt, next_at }]`: restores whose slot still has to be confirmed. */
const RETRY_KEY = "chat_activation_retry";
const IS_PENDING = "activation_state = 'pending' AND activation_revision = revision";

export type ChatSlotBlock = "channel_suspended" | "channel_inactive";

/** What a changed set of rules needs of a channel. */
export interface RuleNeedsContext extends Pick<ChangeContext, "sql"> {
  eventSubTypes(): string[];
  reconcileEventSub(): void;
  bumpChatRuleRevision(): void;
}

export interface ChatActivationContext extends ChangeContext, RuleNeedsContext {
  invalidateRuleCache(): void;
  chatRuleState(): { enabled: boolean; revision: number };
  /** Why the channel can have no slot at all right now; null if it can. */
  chatSlotBlock(): ChatSlotBlock | null;
}

/** What the `DirectoryObject` is asked for. */
export interface ChatSlotDirectory {
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  chatSlotCommitted(channelId: string): Promise<boolean>;
}

interface PendingRule extends Record<string, SqlStorageValue> { id: number; record_id: string; name: string }

/** Rules that wait for their slot, of one restore or of all. */
export function pendingChatRules(ctx: Pick<ChangeContext, "sql">, operationId?: string): PendingRule[] {
  const query = `SELECT id, record_id, name FROM rule WHERE ${IS_PENDING}`;
  return operationId === undefined ? ctx.sql.exec<PendingRule>(query).toArray()
    : ctx.sql.exec<PendingRule>(`${query} AND activation_operation = ? ORDER BY position, id`, operationId).toArray();
}

/** Whether a rule needs the slot once it is on. */
export function needsChatSlot(columns: Pick<RuleColumns, "event_type" | "enabled" | "is_fallback" | "always_actions" | "choices">): boolean {
  return columns.event_type === CHAT_EVENT_TYPE && columns.enabled === 1 &&
    ruleCanHaveChatOutput({ always_actions: parseJson(columns.always_actions), choices: parseJson(columns.choices) },
      columns.is_fallback === 1);
}

/**
 * What a plan may rely on. A committed slot is only certain to stay while a rule that is on needs it: without one, or with
 * rules that merely wait, it may be on its way back to the directory. Then it counts as free and has to be confirmed anew.
 * Checking and applying ask this in the same way, the latter within its transaction.
 */
export function reliableChatSlot(ctx: Pick<RuleNeedsContext, "eventSubTypes">, chat: ChatSlotState): ChatSlotState {
  return chat === "committed" && !ctx.eventSubTypes().includes(CHAT_EVENT_TYPE) ? "available" : chat;
}

/** The types to subscribe to, and whether the channel needs its slot for chat. */
export interface RuleNeeds { types: readonly string[]; chat: boolean }

export function ruleNeeds(ctx: Pick<RuleNeedsContext, "sql" | "eventSubTypes">): RuleNeeds {
  const types = ctx.eventSubTypes();
  return { types, chat: types.includes(CHAT_EVENT_TYPE) || pendingChatRules(ctx).length > 0 };
}

/**
 * What follows once rules have changed. Every change of the demand gets its own revision, so the directory can tell a late
 * message from the current one. A slot that only waiting rules needed has to be given back by the reconciliation, too.
 */
export function followRuleNeeds(ctx: RuleNeedsContext, before: RuleNeeds): void {
  const after = ruleNeeds(ctx);
  if (eventSubTypesChanged(before.types, after.types) || (before.chat && !after.chat)) ctx.reconcileEventSub();
  if (before.chat !== after.chat) ctx.bumpChatRuleRevision();
}

/** Writes the note of a rule that was just written, or takes it off with `state` null. */
export function noteActivation(ctx: Pick<ChangeContext, "sql">, recordId: string, state: "pending" | "failed" | null,
  operationId: string | undefined): void {
  if (state === null) ctx.sql.exec(
    "UPDATE rule SET activation_state = NULL, activation_revision = NULL, activation_operation = NULL WHERE record_id = ?", recordId);
  else ctx.sql.exec("UPDATE rule SET activation_state = ?, activation_revision = revision, activation_operation = ? WHERE record_id = ?",
    state, operationId ?? null, recordId);
}

/** Part of an UPDATE that raises the revision only because the rule moved: its note stays valid. */
export const KEEP_ACTIVATION =
  "activation_revision = CASE WHEN activation_revision = revision THEN revision + 1 ELSE activation_revision END";

/**
 * Switches on what waits for this restore, in one transaction with one entry of the system, and returns how many rules.
 * Only call it right after the directory said that the slot is committed, without an `await` in between.
 */
export function activateChatRules(ctx: ChatActivationContext, operationId: string, now: number): number {
  return settle(ctx, operationId, now, { state: "active" }, "chat_slot_confirmed");
}

/** The rules stay off, now for good, and one entry of the system names the reason. */
export function giveUpChatRules(ctx: ChatActivationContext, operationId: string, now: number, reason: string): void {
  settle(ctx, operationId, now, { state: "off", reason: "chat_slot_missing" }, reason);
}

function settle(ctx: ChatActivationContext, operationId: string, now: number, outcome: Pick<RestoreChatRule, "state" | "reason">,
  reason: string): number {
  const before = ruleNeeds(ctx);
  let count = 0;
  ctx.transaction(() => {
    const rules = pendingChatRules(ctx, operationId);
    count = rules.length;
    for (const rule of rules) {
      if (outcome.state === "active") {
        ctx.sql.exec("UPDATE rule SET enabled = 1, revision = revision + 1, updated_at = ? WHERE id = ?", now, rule.id);
        noteActivation(ctx, rule.record_id, null, operationId);
      } else ctx.sql.exec("UPDATE rule SET activation_state = 'failed' WHERE id = ?", rule.id);
      recording(() => { updateRestoreEntry(ctx, operationId, rule.record_id, outcome); });
    }
    // Only named, without a state: what can be taken back is the restore, and that entry has the state from before it.
    if (count > 0) recordChange(ctx, { actor: systemActor, action: "update", now, reason, operationId: `chat-activation:${operationId}`,
      elements: rules.map((rule) => ({ kind: "rule", key: rule.record_id, name: rule.name, before: null, after: null, guarded: false,
        summary: { event_type: CHAT_EVENT_TYPE, chat_rule: outcome } })) });
    recording(() => { closeRestoreEntry(ctx, operationId); });
    dropRetry(ctx, operationId);
  });
  if (count === 0) return 0;
  ctx.invalidateRuleCache();
  followRuleNeeds(ctx, before);
  return count;
}

/**
 * The entry of the restore says what became of the rule. Its print is the one of now, so that taking the restore back does
 * not mistake the switching on for the work of somebody else.
 */
function updateRestoreEntry(ctx: ChangeContext, operationId: string, recordId: string, outcome: Pick<RestoreChatRule, "state" | "reason">): void {
  const element = ctx.sql.exec<{ id: number; summary: string; was_enabled: number | null }>(
    `SELECT element.id, element.summary, CASE WHEN json_valid(element.before) THEN json_extract(element.before, '$.enabled') END AS was_enabled
     FROM change_element AS element JOIN change_entry AS entry ON entry.seq = element.seq
     WHERE entry.operation_id = ? AND element.element_kind = 'rule' AND element.element_key = ?`, operationId, recordId).toArray()[0];
  if (!element) return;
  const stored = parseJson(element.summary);
  const summary: Record<string, unknown> = { ...isRecord(stored) ? stored : {}, chat_rule: outcome };
  if (outcome.state === "active" && Array.isArray(summary.fields) && element.was_enabled !== null) {
    summary.fields = [...element.was_enabled === 1 ? [] : ["enabled"], ...summary.fields.filter((field) => field !== "enabled")];
  }
  ctx.sql.exec("UPDATE change_element SET summary = ?, after_print = ? WHERE id = ?", JSON.stringify(summary),
    readElementState(ctx, "rule", recordId)?.print ?? null, element.id);
}

/** Rules that were saved, deleted or restored again while they waited: this restore has not switched them on and never will. */
function closeRestoreEntry(ctx: ChangeContext, operationId: string): void {
  ctx.sql.exec(`UPDATE change_element SET summary = json_set(summary, '$.chat_rule', json('{"state":"off"}'))
    WHERE seq = (SELECT seq FROM change_entry WHERE operation_id = ?) AND element_kind = 'rule' AND
      CASE WHEN json_valid(summary) THEN json_extract(summary, '$.chat_rule.state') END = 'pending'`, operationId);
}

/**
 * The Worker has committed the slot for this restore. Asks the directory itself, because the message can be late and the
 * slot gone by now. Whatever is not switched on here is left to the tick.
 */
export async function confirmChatRules(ctx: ChatActivationContext, directory: ChatSlotDirectory, channelId: string,
  operationId: string): Promise<void> {
  if (!readRetries(ctx).some((row) => row.operation_id === operationId) && pendingChatRules(ctx, operationId).length === 0) return;
  if (!await directory.chatSlotCommitted(channelId) || ctx.chatSlotBlock() !== null) return;
  activateChatRules(ctx, operationId, Date.now());
}

interface Retry { operation_id: string; attempt: number; next_at: number }

function readRetries(ctx: Pick<ChangeContext, "readKv">): Retry[] {
  const stored = parseJson(ctx.readKv(RETRY_KEY));
  return !Array.isArray(stored) ? [] : stored.filter((row): row is Retry => isRecord(row) && typeof row.operation_id === "string" &&
    Number.isSafeInteger(row.attempt) && Number.isSafeInteger(row.next_at));
}

function writeRetry(ctx: ChangeContext, retry: Retry): void {
  const rows = readRetries(ctx);
  const isKnown = rows.some((row) => row.operation_id === retry.operation_id);
  ctx.writeKv(RETRY_KEY, JSON.stringify(isKnown ? rows.map((row) => row.operation_id === retry.operation_id ? retry : row) : [...rows, retry]));
}

function dropRetry(ctx: ChangeContext, operationId: string): void {
  const rows = readRetries(ctx);
  const others = rows.filter((row) => row.operation_id !== operationId);
  if (others.length !== rows.length) ctx.writeKv(RETRY_KEY, JSON.stringify(others));
}

/**
 * Has the tick see to the slot of this restore, unless the Worker confirms it first. Also for a rule that is on at once: its
 * reservation runs out if the Worker stops. Call it in the transaction of the restore.
 */
export function scheduleChatSlot(ctx: ChangeContext, operationId: string, now: number): void {
  writeRetry(ctx, { operation_id: operationId, attempt: 0, next_at: now + EVENTSUB_RECONCILE_DELAYS[0]! });
}

/** When the tick has to try next, possibly in the past; null if nothing waits. */
export function nextChatSlotAt(ctx: Pick<ChangeContext, "readKv">): number | null {
  const times = readRetries(ctx).map((row) => row.next_at);
  return times.length === 0 ? null : Math.min(...times);
}

/**
 * For the alarm: tries every restore that is due, each at its own times, and gives up after the last one. The next time is
 * written before the network is asked, so an interrupted tick neither repeats at once nor forgets it.
 */
export async function retryChatRules(ctx: ChatActivationContext, directory: ChatSlotDirectory, channelId: string | null, now: number): Promise<void> {
  const last = EVENTSUB_RECONCILE_DELAYS.length - 1;
  for (const { operation_id: operationId } of readRetries(ctx).filter((row) => row.next_at <= now)) {
    // Read again: the Worker can confirm one while another waits for the directory.
    const retry = readRetries(ctx).find((row) => row.operation_id === operationId);
    if (!retry || retry.next_at > now) continue;
    writeRetry(ctx, { ...retry, attempt: retry.attempt + 1, next_at: now + EVENTSUB_RECONCILE_DELAYS[Math.min(retry.attempt + 1, last)]! });
    try {
      let isDone = false;
      if (retry.attempt <= last && channelId !== null && ctx.chatSlotBlock() === null) {
        try { isDone = await securesSlot(ctx, directory, channelId, operationId); } catch (error) {
          console.error(`chat_activation_failed: ${error instanceof Error ? error.name : "unknown"}`);
        }
      }
      if (isDone) continue;
      const block = ctx.chatSlotBlock();
      if (block !== null) giveUpChatRules(ctx, operationId, Date.now(), block);
      else if (retry.attempt >= last) giveUpChatRules(ctx, operationId, Date.now(), "chat_slot_missing");
    } catch { /* The entry could not be written and is logged. The row still has its next time. */ }
  }
}

/** Whether the restore is settled: its rules are on, or nobody needs the slot any more. */
async function securesSlot(ctx: ChatActivationContext, directory: ChatSlotDirectory, channelId: string, operationId: string): Promise<boolean> {
  const { enabled, revision } = ctx.chatRuleState();
  if (enabled) {
    // True does not mean there is a slot: an older revision gets the same answer.
    await directory.syncChatSlot(channelId, true, revision);
    if (!await directory.chatSlotCommitted(channelId) || ctx.chatSlotBlock() !== null) return false;
  }
  activateChatRules(ctx, operationId, Date.now());
  return true;
}
