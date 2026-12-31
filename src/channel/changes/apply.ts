import type { ChangeActor, ChatSlotState, EventUse, RestoreChatRule, RestoreElement, RestoreInUse, RestorePlanChanged,
  RestoreResponse } from "../../shared/changes";
import { createLinkId } from "../../crypto";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { putInMain, writeAlertPlaces } from "../overlays/alert-places";
import { MAIN_NAME_KEY, overlayExists, readOverlay } from "../overlays/read";
import { eventsUsingTopfi, storedTopfi, topfiOverlay, topfiSceneSize } from "../overlays/topfi";
import { recordTopfiSwitch, topfiDelegationEnabled } from "../topfi-credentials";
import { removeAddress } from "../widgets/addresses";
import { hideUnplacedWidgets } from "../widgets/scenes";
import { removeWidgetRows } from "../widgets/store";
import { ACTOR_MISSING, isChangeActor } from "./actor";
import { AuthorizationError, type CheckedSession } from "./authorize";
import { CHAT_EVENT_TYPE, followRuleNeeds, KEEP_ACTIVATION, needsChatSlot, noteActivation, reliableChatSlot, ruleNeeds,
  scheduleChatSlot, type RuleNeeds, type RuleNeedsContext } from "./chat-activation";
import { forgetMediaDue, runsOnNewerSchema, type ChangeContext } from "./context";
import { elementChange, membersChange } from "./element";
import { planRestore, type PlannedRestore, type RestoreContext } from "./plan";
import { canonicalJson } from "./print";
import { ChangeLogError, changeErrorStatus, recordChange, recording, type ElementChange } from "./record";
import { reserveCounterNames } from "./removal";
import { nextRestoredRevision, raiseRevisionHighWater } from "./revision";
import { CONFIG_GROUPS, CONFIG_ROUTE_GROUPS, OWN_ROW, readSettings, type SettingsGroup } from "./settings";
import { readElementState, readMembersState, statePrint, type ElementState, type StoredListMember } from "./state";
import type { AlertStep, CounterStep, ListMembersStep, ListStep, MediaStep, MemberChanges, OverlayStep, RemoveStep, RestoreStep,
  RuleColumns, RuleOrderStep, RuleStep, SettingsStep, WidgetStep } from "./steps";
import { restoreMedia } from "./trash";
import { eventsUsingAlerts, eventsUsingCounters } from "./usage";

type Planned = Pick<Extract<PlannedRestore, { ok: true }>, "elements" | "steps" | "reserved">;
type WrittenStep = Exclude<RestoreStep, RemoveStep>;

/** What writing a plan needs of a channel. */
export interface ApplyContext extends ChangeContext {
  sceneSize(): { w: number; h: number };
  /** Every overlay loads the frame of Topfi again once it hears of a new version. */
  bumpTopfiOverlayVersion(): void;
}

/** What the whole restore needs besides: the plan, and what follows once the change is kept. */
export interface RestoreEntryContext extends ApplyContext, RuleNeedsContext, Omit<RestoreContext, "now" | "sql" | "readKv"> {
  /** Asks the directory who acts; throws an `AuthorizationError`. */
  confirm(actor: ChangeActor, session: CheckedSession): Promise<ChangeActor>;
  /** Opens the outermost transaction. */
  applySubscriptionCoverageChange<T>(now: number, update: () => T): T;
  invalidateRuleCache(): void;
  notifyTopfiOverlay(): void;
  broadcastCounter(name: string): void;
  broadcastCounterRemoved(name: string): void;
  /** What the overlays show of the widgets, as a text to compare; null if no widget is shown. */
  shownWidgets(): string | null;
  /** Every overlay gets the widgets that are shown now. */
  notifyWidgets(): void;
}

export interface ApplyRestoreInput {
  request: unknown;
  /** The plan the user has seen. */
  planId: string;
  /** What the Worker asked the `DirectoryObject` right before. */
  chat: ChatSlotState;
  /** Whether the Worker holds a slot for this restore, reserved with `operationId`. Without it no rule can get one. */
  slotReserved: boolean;
  /** One per restore. A repeated call with it gets the answer of the first one and changes nothing. */
  operationId: string;
  session: CheckedSession;
  actor: ChangeActor;
}

type RestoreAnswer =
  | { status: 200; body: RestoreResponse }
  | { status: 409; body: RestorePlanChanged | RestoreInUse }
  | { status: number; body: { error: string } };

/**
 * Applies a plan exactly as the user has seen it, or not at all. Plan, change and entry are one transaction, and the check
 * of the permission is the last `await` before it.
 */
export async function applyRestore(ctx: RestoreEntryContext, input: ApplyRestoreInput): Promise<RestoreAnswer> {
  const fail = (error: string, status: number): RestoreAnswer => ({ status, body: { error } });
  if (!isChangeActor(input.actor)) return fail(ACTOR_MISSING.error, 500);
  // What is overwritten can lose references, which only the later version can bring back.
  if (runsOnNewerSchema(ctx)) return fail("delete_locked", 503);
  let actor: ChangeActor;
  try { actor = await ctx.confirm(input.actor, input.session); } catch (error) {
    if (error instanceof AuthorizationError) return fail(error.code, error.status);
    throw error;
  }

  const now = Date.now();
  const needsBefore = ruleNeeds(ctx);
  const overlayVersion = ctx.readKv("topfi_overlay_config_version");
  const widgets = ctx.shownWidgets();
  let applied: Planned | null = null;
  let answer: RestoreAnswer;
  try {
    answer = ctx.applySubscriptionCoverageChange(now, (): RestoreAnswer => {
      const known = readRestoreResponse(ctx, input.operationId);
      if (known) return { status: 200, body: known };
      const chatSlot = reliableChatSlot(ctx, input.chat);
      const planned = planRestore(ctx, input.request, chatSlot, now);
      if (!planned.ok) {
        // An entry that expired since the check. There is no plan without it.
        return planned.status === 404 ? { status: 409, body: { error: "plan_changed", plan: null } } : fail(planned.error, planned.status);
      }
      if (planned.plan.plan_id !== input.planId) return { status: 409, body: { error: "plan_changed", plan: planned.plan } };
      if (!planned.plan.applicable) return fail("restore_not_applicable", 409);
      const usedBy = eventsUsing(ctx, planned.steps);
      if (usedBy.length > 0) return { status: 409, body: { error: "in_use", used_by: usedBy } };
      const needsSlot = usesChatSlot(planned.steps);
      // Can only be if the plan has changed twice since the Worker asked for it. Checking again reserves one.
      if (needsSlot && !input.slotReserved) return { status: 409, body: { error: "plan_changed", plan: planned.plan } };
      applyPlan(ctx, planned, actor, now, { operationId: input.operationId, holdsSlot: chatSlot === "committed" });
      if (needsSlot) scheduleChatSlot(ctx, input.operationId, now);
      applied = planned;
      return { status: 200, body: readRestoreResponse(ctx, input.operationId)! };
    });
  } catch (error) {
    if (error instanceof ChangeLogError) return fail(error.code, changeErrorStatus(error));
    throw error;
  }
  if (applied) followUp(ctx, applied, { needs: needsBefore, overlayVersion, widgets });
  return answer;
}

/** Events that wait or play with something that would be removed, as for a single deletion, or with Topfi if it would move. */
function eventsUsing(ctx: ChangeContext, steps: readonly RestoreStep[]): EventUse[] {
  const keys = (kind: RemoveStep["element_kind"]): string[] =>
    steps.flatMap((step) => step.kind === "remove" && step.element_kind === kind ? [step.key] : []);
  const [alerts, counters] = [keys("alert"), new Set(keys("counter"))];
  const ids = new Set(alerts.length === 0 ? [] : ctx.sql.exec<{ id: number }>(
    "SELECT id FROM alert WHERE record_id IN (SELECT value FROM json_each(?))", JSON.stringify(alerts)).toArray().map((row) => row.id));
  const found = [...ids.size > 0 ? eventsUsingAlerts(ctx, ids) : [], ...counters.size > 0 ? eventsUsingCounters(ctx, counters) : [],
    ...movesTopfi(ctx, steps) ? eventsUsingTopfi(ctx) : []];
  return [...new Map(found.map((event) => [event.id, event])).values()].sort((a, b) => a.id - b.id);
}

/** Whether Topfi is in another scene afterwards. Its settings can also name a scene that is missing and comes back now. */
function movesTopfi(ctx: ChangeContext, steps: readonly RestoreStep[]): boolean {
  const settings = steps.find((step): step is SettingsStep => step.kind === "settings" && step.key === "topfi")?.values ??
    readSettings(ctx, "topfi");
  const key = typeof settings?.overlay === "string" ? settings.overlay : MAIN_OVERLAY;
  const exists = overlayExists(ctx, key) || steps.some((step) => step.kind === "overlay" && step.key === key);
  return (exists ? key : MAIN_OVERLAY) !== topfiOverlay(ctx);
}

/** What follows from any saved change, once for the whole restore and only after its transaction. `before` is from before it. */
function followUp(ctx: RestoreEntryContext, { steps }: Planned,
  before: { needs: RuleNeeds; overlayVersion: string | null; widgets: string | null }): void {
  forgetMediaDue(ctx);
  ctx.invalidateRuleCache();
  followRuleNeeds(ctx, before.needs);
  if (ctx.readKv("topfi_overlay_config_version") !== before.overlayVersion) ctx.notifyTopfiOverlay();
  for (const step of steps) {
    if (step.kind === "counter") ctx.broadcastCounter(step.key);
    if (step.kind === "remove" && step.element_kind === "counter") ctx.broadcastCounterRemoved(step.key);
  }
  if (ctx.shownWidgets() !== before.widgets) ctx.notifyWidgets();
}

/** Whether the plan brings back a rule for chat that is on, so that the channel needs its slot. */
export function usesChatSlot(steps: readonly RestoreStep[]): boolean {
  return steps.some((step) => step.kind === "rule" && needsChatSlot(step.columns));
}

/** The answer to a restore that has its entry already, with the rules for chat as they are now; null if there is none. */
export function readRestoreResponse(ctx: ChangeContext, operationId: string): RestoreResponse | null {
  const entry = ctx.sql.exec<{ seq: number }>(
    "SELECT seq FROM change_entry WHERE operation_id = ? AND action = 'restore'", operationId).toArray()[0];
  if (!entry) return null;
  const elements = ctx.sql.exec<{ element_kind: string; element_key: string; element_name: string; summary: string }>(
    "SELECT element_kind, element_key, element_name, summary FROM change_element WHERE seq = ? ORDER BY id", entry.seq).toArray();
  return { seq: entry.seq, restored: elements.length, chat_rules: elements.flatMap((element) => {
    const summary = parseJson(element.summary);
    if (element.element_kind !== "rule" || !isRecord(summary) || !isRecord(summary.chat_rule)) return [];
    return [{ record_id: element.element_key, name: typeof summary.name === "string" ? summary.name : element.element_name,
      ...summary.chat_rule as Pick<RestoreChatRule, "state" | "reason"> }];
  }) };
}

/**
 * Writes all steps of a plan and one entry with every element that was changed, each with the state it had before, and
 * returns the `seq` of the entry. Call it in the transaction that made the plan: if it throws, nothing may stay.
 */
export function applyPlan(ctx: ApplyContext, planned: Planned, actor: ChangeActor, now: number, slot: ChatSlotClaim): number {
  return recordChange(ctx, { actor, action: "restore", origin: "restore", now, operationId: slot.operationId,
    elements: restoredElements(ctx, planned, now, slot) });
}

/** With `holdsSlot` rules for chat are on at once, else they wait for the slot in the name of `operationId`. */
interface ChatSlotClaim { operationId: string; holdsSlot: boolean }

/** Never holds more than one large state: `readBefore` reads each one right before it is overwritten. */
function* restoredElements(ctx: ApplyContext, { elements, steps, reserved }: Planned, now: number,
  slot: ChatSlotClaim): Generator<ElementChange, void, undefined> {
  const planned = new Map<string, RestoreElement[]>();
  for (const element of elements) {
    const id = `${element.kind}:${element.key}`;
    planned.set(id, [...planned.get(id) ?? [], element]);
  }
  const all = steps.filter((step) => step.kind !== "remove");
  const early = readEarly(ctx, all);
  for (const step of steps) if (step.kind === "remove") yield removeImported(ctx, step);
  if (reserved.length > 0) reserveCounterNames(ctx, reserved);
  const names = freeNames(ctx, all);
  const revised = new Set<string>();
  const topfiScene = (): string => canonicalJson([topfiOverlay(ctx), topfiSceneSize(ctx)]);
  const topfiBefore = topfiScene();
  let isConfigChanged = false;
  let isOverlayChanged = false;
  for (const step of all) {
    let before = step.kind === "media" ? null : recording(() => readBefore(ctx, step, early, names));
    const sources = sourcesOf(step, planned);
    let details: Record<string, unknown> = sources.length > 1 ? { source_seqs: sources } : {};
    let isGuarded = false;
    switch (step.kind) {
      case "media": before = writeMedia(ctx, step, now); break;
      case "list": {
        // Read before the list changes, because they are the difference to it.
        const { upsert, remove } = step;
        writeList(ctx, step, { upsert, remove });
        // Whoever is taken off a list is as protected as with any other removal.
        isGuarded = remove.length > 0;
        // Logins to show, as for a change of single members. They can be the same, so the ids tell who it was.
        if (isGuarded) details = { ...details, removed: loginsOf(before, remove), removed_ids: remove };
        break;
      }
      case "list_members": {
        const { upsert, remove } = step;
        writeMembers(ctx, step.id, { upsert, remove });
        reviseList(ctx, step.id);
        break;
      }
      case "counter":
        writeCounter(ctx, step, now);
        // Nobody could tell otherwise that a reset was taken back already.
        details = { source_seqs: step.source_seqs,
          value: ctx.sql.exec<{ value: number }>("SELECT value FROM counter WHERE name = ?", step.key).one().value };
        break;
      case "overlay": writeOverlay(ctx, step, now); break;
      case "widget": writeWidget(ctx, step, now); break;
      case "alert": writeAlert(ctx, step, now); break;
      case "rule": {
        const { columns } = step;
        const activation = activationOf(step, columns, planned, slot);
        writeRule(ctx, step, { ...columns, enabled: activation && activation.state !== "active" ? 0 : columns.enabled }, now);
        if (activation) noteActivation(ctx, step.key, activation.state === "pending" ? "pending"
          : activation.reason === "chat_slot_full" ? "failed" : null, slot.operationId);
        revised.add(step.key);
        if (activation) details = { ...details, chat_rule: activation };
        break;
      }
      case "rule_order": writeOrder(ctx, step, revised, now); break;
      case "settings":
        isOverlayChanged = writeSettings(ctx, step) || isOverlayChanged;
        isConfigChanged ||= CONFIG_ROUTE_GROUPS.includes(step.key as SettingsGroup);
        break;
    }
    if (step.source_seq === null && step.kind === "rule_order") continue; // Only follows from the new rules.
    const element = recording(() => changeOf(step, before, readState(ctx, step)));
    yield { ...element, guarded: element.guarded || isGuarded, summary: { ...element.summary, ...details }, ...(step.source_seq === null ? {} : { sourceSeq: step.source_seq }) };
  }
  if (isConfigChanged) ctx.writeKv("settings_revision", String(Number(ctx.readKv("settings_revision") ?? 1) + 1));
  if (isOverlayChanged || topfiScene() !== topfiBefore) ctx.bumpTopfiOverlayVersion();
}

const TABLES = { rule: "rule", alert: "alert", list: "user_list", overlay: "overlay", widget: "widget" } as const;

/** Deletes something an import created, as its own route would do it. */
function removeImported(ctx: ChangeContext, { element_kind: kind, key, source_seq: sourceSeq, source_seqs: sources }: RemoveStep): ElementChange {
  const before = recording(() => readElementState(ctx, kind, key));
  if (!before) throw new Error("imported_element_missing");
  if (kind === "counter") ctx.sql.exec("DELETE FROM counter WHERE name = ?", key);
  else if (kind === "widget") removeWidgetRows(ctx, Number(before.row.id), Number(before.row.revision));
  else {
    raiseRevisionHighWater(ctx, Number(before.row.revision));
    ctx.sql.exec(`DELETE FROM ${TABLES[kind]} WHERE record_id = ?`, key);
  }
  const element = recording(() => elementChange(kind, key, before, null));
  return { ...element, sourceSeq, summary: { ...element.summary, ...(sources.length > 1 ? { source_seqs: sources } : {}) } };
}

function loginsOf(list: ElementState | null, userIds: readonly string[]): string[] {
  const ids = new Set(userIds);
  return (list?.row.members as StoredListMember[] | undefined ?? []).filter(([id]) => ids.has(id)).map(([, login]) => login);
}

/** The elements of a plan by `kind:key`. */
type PlannedElements = ReadonlyMap<string, readonly RestoreElement[]>;

/** All entries this step takes something back from. A whole list and changes of its members are one step. */
function sourcesOf(step: WrittenStep, planned: PlannedElements): number[] {
  if (step.kind === "counter") return step.source_seqs;
  const kinds: readonly string[] = step.kind === "list" ? ["list", "list_members"] : [step.kind];
  return [...new Set(kinds.flatMap((kind) => planned.get(`${kind}:${step.key}`) ?? []).filter((element) => element.status !== "impossible")
    .flatMap((element) => element.source_seqs))].sort((a, b) => a - b);
}

function readState(ctx: ChangeContext, step: WrittenStep): ElementState | null {
  return step.kind === "list_members" ? readMembersState(ctx, step.key, step.user_ids) : readElementState(ctx, step.kind, step.key);
}

/**
 * What a later write of the same restore would falsify, read before the first one: the references of a rule name its alerts
 * as they are now, and an order has the rules of now. Both are small.
 */
interface EarlyStates { refs: Map<RestoreStep, ElementState["refs"]>; orders: Map<RestoreStep, ElementState | null> }

function readEarly(ctx: ChangeContext, steps: readonly WrittenStep[]): EarlyStates {
  const early: EarlyStates = { refs: new Map(), orders: new Map() };
  recording(() => {
    for (const step of steps) {
      if (step.kind === "rule") early.refs.set(step, readState(ctx, step)?.refs ?? null);
      if (step.kind === "rule_order") early.orders.set(step, readState(ctx, step));
    }
  });
  return early;
}

/** The state right before a step is written, as it was before the whole restore. */
function readBefore(ctx: ChangeContext, step: WrittenStep, early: EarlyStates, names: ReadonlyMap<RestoreStep, string>): ElementState | null {
  if (step.kind === "rule_order") return early.orders.get(step) ?? null;
  const state = readState(ctx, step);
  if (!state) return null;
  if (step.kind === "rule") return { ...state, refs: early.refs.get(step) ?? null };
  const name = names.get(step);
  if (name === undefined || !isRenamed(step)) return state;
  const row = { ...state.row, name };
  return { ...state, name, row, print: statePrint(step.kind, row) };
}

function changeOf(step: WrittenStep, before: ElementState | null, after: ElementState | null): ElementChange {
  return step.kind === "list_members" ? membersChange(step.key, before, after) : elementChange(step.kind, step.key, before, after);
}

/**
 * Whether a rule for chat is on afterwards; null for any other rule. Without a slot that is certain to stay it waits. „Sonst“
 * cannot be off, so the plan does not let it through then.
 */
function activationOf(step: RuleStep, columns: RuleColumns, planned: PlannedElements, { holdsSlot }: ChatSlotClaim):
Pick<RestoreChatRule, "state" | "reason"> | null {
  if (columns.event_type !== CHAT_EVENT_TYPE) return null;
  if (columns.enabled === 1) return { state: holdsSlot || !needsChatSlot(columns) ? "active" : "pending" };
  const issues = planned.get(`rule:${step.key}`)?.[0]?.issues ?? [];
  const reason = (["chat_slot_full", "list_missing"] as const).find((code) => issues.some((issue) => issue.code === code));
  return { state: "off", ...(reason ? { reason } : {}) };
}

/** Kinds with unique names that a restore can swap between two records. The first scene is no record. */
function isRenamed(step: RestoreStep): step is AlertStep | ListStep | WidgetStep | OverlayStep & { id: number } {
  return step.kind === "alert" || step.kind === "list" || step.kind === "widget" || step.kind === "overlay" && step.id !== null;
}

/** Names are unique. Records that get another one give theirs up first, so that two of them can swap. Returns those names. */
function freeNames(ctx: ChangeContext, steps: readonly RestoreStep[]): Map<RestoreStep, string> {
  const names = new Map<RestoreStep, string>();
  for (const step of steps) {
    if (!isRenamed(step) || step.op !== "update") continue;
    const { name } = ctx.sql.exec<{ name: string }>(`SELECT name FROM ${TABLES[step.kind]} WHERE id = ?`, step.id).one();
    if (name === step.name) continue;
    names.set(step, name);
    // No name can contain this character.
    ctx.sql.exec(`UPDATE ${TABLES[step.kind]} SET name = ? WHERE id = ?`, `\u0001${step.key}`, step.id);
  }
  return names;
}

/** Returns the state that was overwritten; null if the medium only came out of the trash. */
function writeMedia(ctx: ChangeContext, step: MediaStep, now: number): ElementState | null {
  if (step.untrash && !restoreMedia(ctx, step.id, now)) throw new Error("media_not_in_trash");
  if (!step.values) return null;
  const before = recording(() => readElementState(ctx, "media", step.key));
  ctx.sql.exec("UPDATE media SET name = ?, trim_start_ms = ?, trim_end_ms = ?, volume = ? WHERE id = ?",
    step.values.name, step.values.trim_start_ms, step.values.trim_end_ms, step.values.volume, step.id);
  return before;
}

function writeList(ctx: ChangeContext, step: ListStep, members: MemberChanges): void {
  if (step.op === "insert") ctx.sql.exec("INSERT INTO user_list (id, name, system, record_id, revision) VALUES (?, ?, 0, ?, ?)",
    step.id, step.name, step.key, nextRestoredRevision(ctx));
  else {
    ctx.sql.exec("UPDATE user_list SET name = ? WHERE id = ?", step.name, step.id);
    reviseList(ctx, step.id);
  }
  writeMembers(ctx, step.id, members);
}

function reviseList(ctx: ChangeContext, id: number): void {
  ctx.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ?", id);
}

/** One parameter for all members: a query takes at most 100. */
function writeMembers(ctx: ChangeContext, listId: ListMembersStep["id"], { upsert, remove }: MemberChanges): void {
  if (remove.length > 0) ctx.sql.exec(
    "DELETE FROM list_member WHERE list_id = ? AND user_id IN (SELECT value FROM json_each(?))", listId, JSON.stringify(remove));
  if (upsert.length > 0) ctx.sql.exec(
    `INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
     SELECT json_extract(value, '$[0]'), ?, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]')
     FROM json_each(?) WHERE true
     ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
       added_at = excluded.added_at`, listId, JSON.stringify(upsert));
}

function writeCounter(ctx: ChangeContext, step: CounterStep, now: number): void {
  const { value } = step;
  // Counting stops at the same bounds.
  const bounded = (next: number): number => Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, next));
  if (step.op === "update") {
    const next = "set" in value ? value.set
      : ctx.sql.exec<{ value: number }>("SELECT value FROM counter WHERE name = ?", step.key).one().value + value.add;
    ctx.sql.exec("UPDATE counter SET label = ?, goal = ?, value = ?, updated_at = ? WHERE name = ?",
      step.label, step.goal, bounded(next), now, step.key);
    return;
  }
  if (!("set" in value)) throw new Error("counter_without_value");
  ctx.sql.exec("INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, ?, ?)",
    step.key, step.label, bounded(value.set), step.goal, now);
  const reserved = parseJson(ctx.readKv("counter_name_tombstones"));
  if (Array.isArray(reserved) && reserved.includes(step.key)) {
    ctx.writeKv("counter_name_tombstones", JSON.stringify(reserved.filter((name) => name !== step.key)));
  }
}

function writeAlert(ctx: ChangeContext, step: AlertStep, now: number): void {
  if (step.op === "insert") ctx.sql.exec("INSERT INTO alert (id, name, doc, updated_at, record_id, revision) VALUES (?, ?, ?, ?, ?, ?)",
    step.id, step.name, step.doc, now, step.key, nextRestoredRevision(ctx));
  else ctx.sql.exec("UPDATE alert SET name = ?, doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
    step.name, step.doc, now, step.id);
  if (step.places) writeAlertPlaces(ctx, step.key, step.places);
  // The state is from before the scenes, when every alert was in the only one.
  else if (step.op === "insert") putInMain(ctx, step.key);
}

/** A scene that comes back gets a new address, because the old one may be the reason why it was deleted. */
function writeOverlay(ctx: ChangeContext, { op, key, id, name, size }: OverlayStep, now: number): void {
  if (size === null) ctx.writeKv(MAIN_NAME_KEY, name);
  else if (op === "insert") ctx.sql.exec(
    "INSERT INTO overlay (id, record_id, name, w, h, link_id, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id, key, name, size.w, size.h, createLinkId(), nextRestoredRevision(ctx), now);
  else ctx.sql.exec("UPDATE overlay SET name = ?, w = ?, h = ?, updated_at = ?, revision = revision + 1 WHERE record_id = ?",
    name, size.w, size.h, now, key);
}

/**
 * Whether it is shown stays as it is, except in scenes it is no longer in. The address of a web page stays, too, but what
 * comes back after its deletion has none, not even one that a version left behind which does not know addresses.
 */
function writeWidget(ctx: ChangeContext, step: WidgetStep, now: number): void {
  if (step.op === "insert") {
    ctx.sql.exec("INSERT INTO widget (id, record_id, kind, name, settings, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      step.id, step.key, step.widget_kind, step.name, step.settings, nextRestoredRevision(ctx), now);
    removeAddress(ctx, step.key);
  } else ctx.sql.exec("UPDATE widget SET name = ?, settings = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
    step.name, step.settings, now, step.id);
  ctx.sql.exec("DELETE FROM widget_place WHERE widget_id = ?", step.id);
  for (const [overlay, x, y, sw] of step.places) {
    ctx.sql.exec("INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, ?, ?, ?)", step.id, overlay, x, y, sw);
  }
  hideUnplacedWidgets(ctx, step.id);
}

/** A new rule gets its place from the order of its event type, which follows. */
function writeRule(ctx: ChangeContext, step: RuleStep, content: RuleColumns, now: number): void {
  const columns = { ...content, updated_at: now };
  const names = Object.keys(columns);
  if (step.op === "update") {
    ctx.sql.exec(`UPDATE rule SET ${names.map((name) => `${name} = ?`).join(", ")}, revision = revision + 1 WHERE id = ?`,
      ...Object.values(columns), step.id);
    return;
  }
  ctx.sql.exec(`INSERT INTO rule (${names.join(", ")}, id, position, record_id, revision) VALUES (${names.map(() => "?").join(", ")}, ?, 0, ?, ?)`,
    ...Object.values(columns), step.id, step.key, nextRestoredRevision(ctx));
}

/**
 * Places every rule of the event type. If the order itself comes back, each rule that moves gets a new revision, unless
 * this restore gave it one already. Rules that only make room for new ones keep theirs, as when a rule is created.
 */
function writeOrder(ctx: ChangeContext, step: RuleOrderStep, revised: ReadonlySet<string>, now: number): void {
  const places = new Map(ctx.sql.exec<{ record_id: string; position: number }>(
    "SELECT record_id, position FROM rule WHERE event_type = ?", step.key).toArray().map((rule) => [rule.record_id, rule.position]));
  for (const [position, recordId] of step.record_ids.entries()) {
    if (places.get(recordId) === position) continue;
    if (step.source_seq === null || revised.has(recordId)) {
      ctx.sql.exec("UPDATE rule SET position = ? WHERE record_id = ?", position, recordId);
    } else ctx.sql.exec(`UPDATE rule SET position = ?, revision = revision + 1, updated_at = ?, ${KEEP_ACTIVATION} WHERE record_id = ?`,
      position, now, recordId);
  }
}

/** Replaces the whole group and returns whether the overlays have to load the frame of Topfi again, but for its scene. */
function writeSettings(ctx: ApplyContext, step: SettingsStep): boolean {
  const { key, values } = step;
  if (Object.hasOwn(CONFIG_GROUPS, key)) {
    const sizeBefore = canonicalJson(ctx.sceneSize());
    const keys: readonly string[] = CONFIG_GROUPS[key as keyof typeof CONFIG_GROUPS];
    const stored = parseJson(ctx.readKv("config"));
    const others = Object.entries(isRecord(stored) ? stored : {}).filter(([name]) => !keys.includes(name));
    ctx.writeKv("config", JSON.stringify({ ...Object.fromEntries(others), ...values }));
    return canonicalJson(ctx.sceneSize()) !== sizeBefore;
  }
  const kvKey = OWN_ROW[key as keyof typeof OWN_ROW];
  if (key !== "topfi") {
    ctx.writeKv(kvKey, Object.keys(values).length === 0 ? "null" : JSON.stringify(key === "block_terms" ? values.block_terms : values));
    return false;
  }
  const stored = parseJson(ctx.readKv(kvKey));
  const wasEnabled = topfiDelegationEnabled(ctx.readKv(kvKey));
  const { overlay = MAIN_OVERLAY, ...content } = values;
  // The scenes and the size of the first one come before, so this is the size afterwards.
  const { w, h } = readOverlay(ctx, String(overlay)) ?? ctx.sceneSize();
  ctx.writeKv(kvKey, storedTopfi(content, overlay, { w, h }));
  const isSwitched = wasEnabled !== topfiDelegationEnabled(ctx.readKv(kvKey));
  if (isSwitched) recordTopfiSwitch(ctx);
  return isSwitched || canonicalJson(isRecord(stored) ? stored.embed ?? null : null) !== canonicalJson(values.embed ?? null);
}
