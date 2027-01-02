import type { ChangeActor } from "../../shared/changes";
import type { FieldChange, PlaceChange, SceneContent, SceneContentResult, TopfiContentChange } from "../../shared/overlays";
import { DEFAULT_WIDGET_PLACE, isWidgetPlaceValue, WIDGET_LIMIT, WIDGET_PLACE_LIMIT } from "../../shared/widgets";
import { followRuleNeeds, ruleNeeds, type RuleNeedsContext } from "../changes/chat-activation";
import { changeElements, type SingleChange } from "../changes/element";
import type { ReferenceLookup } from "../changes/lookup";
import { ALERT_LIMIT, MAIN_OVERLAY } from "../constants";
import { hasOnly, isRecord, numberInRange, parseJson } from "../helpers";
import { writeNewRule } from "../rule-create";
import { failure, invalid, type StoreFailure } from "../store-failure";
import type { PreparedTopfi } from "../topfi";
import type { WidgetContext } from "../widgets/context";
import { announceSwitches, writeHidden, writeShown, type SwitchChange } from "../widgets/live";
import { placedOverlays, shownOverlays } from "../widgets/scenes";
import {
  freeWidgetName, placeOf, raiseWidgetRevision, readWidgets, removePlace, writePlace, writeWidgetUpdate, type WidgetRow, type WidgetUpdate
} from "../widgets/store";
import type { OverlayPlace } from "./alert-places";
import { planTopfiMove, topfiSettingsIn } from "./move-topfi";
import { alertChange, alertRemoval, alertState, readAlertRows, writeAlertChange, type AlertChange } from "./place-alerts";
import { readOverlay } from "./read";
import { planSceneRules, ruleListProblems, type PlannedSceneRule } from "./scene-rules";
import { sizeProblems, writeOverlaySize } from "./store";
import { isTopfiPlaceValue, topfiEmbed, topfiEmbedAt, topfiOverlay, topfiPixels } from "./topfi";
import { contentShapeProblems, namesContent, planWidgetContent } from "./widget-content";

/*
 * Saves everything somebody changed in a scene: all of it or nothing, with one entry in the history and one message to each
 * page. A rule that comes with it has an entry of its own, as if it had been created by itself. What a request names it
 * compares by value, not by revision: only who changed the same number is in its way. The content of a widget is compared as
 * a whole, see `widget-content.ts`.
 */

export interface SaveContentContext extends WidgetContext, RuleNeedsContext {
  /** What a rule can point to. */
  references(): ReferenceLookup;
  /** A transaction that also sees to what the channel knows of its subs, for a change of its rules. */
  applySubscriptionCoverageChange<T>(now: number, update: () => T): T;
  invalidateRuleCache(): void;
  /** Raises the version of the Topfi settings; in the transaction that changes what the pages get. */
  bumpTopfiVersion(): void;
  /** Decrypts the credentials of Topfi, so that `notifyTopfi` has nothing to wait for; null if it cannot. */
  prepareTopfi(): Promise<PreparedTopfi | null>;
  notifyTopfi(prepared: PreparedTopfi | null): void;
}

type Size = { w: number; h: number };
type Problem = { field: string; code: string };
type ElementKey = Pick<SingleChange, "kind" | "key" | "secret">;

interface WidgetChange {
  id: number;
  /** As it is stored before. */
  row: WidgetRow;
  /** Its new content, null if that stays. */
  update: WidgetUpdate | null;
  /** Where it goes, null if it is there already. */
  place: OverlayPlace | null;
  /** `if_possible`: it stays off if it cannot be shown, and the rest is saved. */
  show: "required" | "if_possible" | null;
  hide: boolean;
  takeOut: boolean;
  /** Whether pages show what changes: its place here, or its content in any scene. */
  isNews: boolean;
}

/** What has to be written: only what is not yet as wanted. */
interface ContentPlan {
  size: Size | null;
  alerts: AlertChange[];
  widgets: WidgetChange[];
  /** The new text for `topfi`. */
  topfi: string | null;
  rules: PlannedSceneRule[];
  /** Whether the page of Topfi needs its config anew. */
  notifiesTopfi: boolean;
}

/** Thrown in the transaction, so that nothing of it stays. */
class Refusal extends Error {
  constructor(readonly failure: StoreFailure) { super(failure.error); }
}

const FIELDS = ["x", "y", "sw"] as const;

/**
 * Saves `input`, a `SceneContent`, into the scene `key`. Tells the pages itself; the caller only calls `nextWake()`
 * afterwards: widgets are due at another time, and an alert that waits may have lost its last scene. If the entry cannot be
 * written, a `ChangeLogError` is thrown and nothing is changed. `notShown` is null if nothing is to be shown only if it can be.
 */
export async function saveContent(ctx: SaveContentContext, key: string, input: Record<string, unknown>,
  actor: ChangeActor): Promise<{ ok: true; notShown: NotShown | null } | StoreFailure> {
  const problems = contentProblems(input);
  if (problems.length > 0) return invalid(problems);
  const content = input as SceneContent;
  const concernsTopfi = content.topfi !== undefined || content.size !== undefined && topfiOverlay(ctx) === key;
  const prepared = concernsTopfi ? await ctx.prepareTopfi() : null;
  // One synchronous section from here to the last message: no `await` may come in between.
  const now = Date.now();
  const plan = planContent(ctx, key, content, now);
  if ("ok" in plan) return plan;
  const needsBefore = plan.rules.length > 0 ? ruleNeeds(ctx) : null;
  let switches: Switches;
  try {
    switches = writeContent(ctx, key, plan, actor, now);
  } catch (error) {
    if (error instanceof Refusal) return error.failure;
    throw error;
  }
  if (needsBefore) {
    ctx.invalidateRuleCache();
    followRuleNeeds(ctx, needsBefore);
  }
  if (plan.size || switches.hasChanged || plan.widgets.some(({ isNews }) => isNews)) announceSwitches(ctx, switches.runs);
  if (plan.notifiesTopfi) ctx.notifyTopfi(prepared);
  const isOptional = content.widgets?.some(({ shown }) => shown === "auto") === true;
  return { ok: true, notShown: isOptional ? switches.notShown : null };
}

type NotShown = SceneContentResult["not_shown"];

/** `runs`: the widgets whose run began anew or ended. */
interface Switches { runs: number[]; hasChanged: boolean; notShown: NotShown }

/** Size, content, places, show, hide, take out, rules: each counts for all that comes after it. */
function writeContent(ctx: SaveContentContext, key: string, { size, alerts, widgets, topfi, rules, notifiesTopfi }: ContentPlan,
  actor: ChangeActor, now: number): Switches {
  const switches: Switches = { runs: [], hasChanged: false, notShown: [] };
  const note = (id: number, change: SwitchChange): void => {
    if (change === "run") switches.runs.push(id);
    if (change) switches.hasChanged = true;
  };
  const elements: ElementKey[] = [
    ...(size ? [key === MAIN_OVERLAY ? { kind: "settings" as const, key: "scene" } : { kind: "overlay" as const, key }] : []),
    ...alerts.map(({ row }) => ({ kind: "alert" as const, key: row.record_id })),
    ...widgets.filter(({ update, place, takeOut }) => update || place || takeOut)
      .map(({ row, update }) => ({ kind: "widget" as const, key: row.record_id, secret: update?.address?.secret })),
    ...(topfi === null ? [] : [{ kind: "settings" as const, key: "topfi" }])
  ];
  const write = (): void => {
    if (size) writeOverlaySize(ctx, key, size, now);
    for (const change of alerts) writeAlertChange(ctx, key, change, now);
    for (const { row, update } of widgets) if (update && update.name !== row.name) freeWidgetName(ctx, row);
    for (const { row, update } of widgets) if (update) writeWidgetUpdate(ctx, row, update, now);
    for (const { id, update, place, takeOut } of widgets) {
      if (place) writePlace(ctx, id, key, place);
      // Once for each request: a new content has raised it already.
      if (!update && (place || takeOut)) raiseWidgetRevision(ctx, id, now);
    }
    if (topfi !== null) ctx.writeKv("topfi", topfi);
    if (notifiesTopfi) ctx.bumpTopfiVersion();
    for (const { id, row, show } of widgets) {
      if (!show) continue;
      const shown = writeShown(ctx, id, now, { overlay: key });
      if (shown.ok) note(id, shown.change);
      // It has written nothing when it says so.
      else if (show === "if_possible" && (shown.error === "chat_unavailable" || shown.error === "widget_empty")) {
        switches.notShown.push({ id, record_id: row.record_id, reason: shown.error });
      } else throw new Refusal({ ...shown, kind: "widget", id });
    }
    for (const { id } of widgets.filter(({ hide }) => hide)) note(id, writeHidden(ctx, id, key));
    for (const { id } of widgets.filter(({ takeOut }) => takeOut)) {
      if (removePlace(ctx, id, key)) switches.hasChanged = true;
    }
  };
  const writeAll = (): void => {
    // What is shown is operation, not configuration: alone it leaves no entry.
    if (elements.length === 0) write();
    else changeElements(ctx, { elements, action: "update", actor, now }, write);
    for (const { recordId, rule } of rules) writeNewRule(ctx, rule, recordId, actor, now);
  };
  if (rules.length > 0) ctx.applySubscriptionCoverageChange(now, writeAll);
  else ctx.transaction(writeAll);
  return switches;
}

/** Reads what is stored and compares. Writes nothing. */
function planContent(ctx: SaveContentContext, key: string, content: SceneContent, now: number): ContentPlan | StoreFailure {
  const overlay = readOverlay(ctx, key);
  if (!overlay) return failure("overlay_not_found", 404);
  const stored = { w: overlay.w, h: overlay.h };
  const resized = content.size && !isSameSize(stored, content.size.to) ? content.size : null;
  if (resized && !isSameSize(stored, resized.from)) return failure("revision_conflict", 409);
  const size = resized?.to ?? stored;

  const alerts = planAlerts(ctx, key, content.alerts ?? [], size);
  if (!Array.isArray(alerts)) return alerts;
  const widgets = planWidgets(ctx, key, content.widgets ?? [], now);
  if (!Array.isArray(widgets)) return widgets;
  const topfi = content.topfi === undefined ? null : planTopfi(ctx, key, content.topfi, size);
  if (topfi !== null && typeof topfi !== "string") return topfi;
  const rules = planSceneRules(ctx, key, content.rules ?? [], alerts);
  if (!Array.isArray(rules)) return rules;
  return { size: resized?.to ?? null, alerts, widgets, topfi, rules,
    notifiesTopfi: topfi !== null || resized !== null && topfiOverlay(ctx) === key };
}

function planAlerts(ctx: SaveContentContext, key: string, wanted: NonNullable<SceneContent["alerts"]>, size: Size): AlertChange[] | StoreFailure {
  const rows = readAlertRows(ctx, key, wanted.map(({ id }) => id));
  const changes: AlertChange[] = [];
  for (const [index, item] of wanted.entries()) {
    const about = { kind: "alert", id: item.id } as const;
    const row = rows.get(item.id);
    if (!row) return { ...failure("alert_not_found", 404), ...about };
    if (row.record_id !== item.record_id) return replaced(row, about);
    if (item.placed === false) {
      const removal = alertRemoval(key, row);
      if (removal) changes.push(removal);
      continue;
    }
    const { isPlaced, on, place: today } = alertState(key, row);
    if (!isPlaced && item.placed !== true) {
      if (item.on !== undefined || namesPlace(item)) return { ...failure("alert_not_placed", 409), ...about };
      continue;
    }
    // Nobody can have moved what is only added now, but in the first scene its place is `frame`, which is there all the same.
    const place = isPlaced || key === MAIN_OVERLAY ? mergePlace(today, item) : wantedPlace(today, item);
    if (!place) return { ...failure("revision_conflict", 409), ...about };
    // `size` only counts in the first scene, and there it is the one of that scene.
    const change = alertChange(key, row, { on: item.on ?? (!isPlaced || on), place }, size);
    if (typeof change === "string") return { ...invalid([{ field: `alerts[${String(index)}].doc`, code: change }]), ...about };
    if (change) changes.push(change);
  }
  return changes;
}

function planWidgets(ctx: SaveContentContext, key: string, wanted: NonNullable<SceneContent["widgets"]>, now: number): WidgetChange[] | StoreFailure {
  const changes: WidgetChange[] = [];
  // Only what the widgets are called at the end counts, so all new names are known before the first one is checked.
  const renamed = new Map(wanted.flatMap(({ id, content }) =>
    content?.name === undefined ? [] : [[id, content.name.trim()] as const]));
  for (const [index, item] of wanted.entries()) {
    const { id, placed, shown } = item;
    const about = { kind: "widget", id } as const;
    const row = readWidgets(ctx, id, key)[0];
    if (!row) return { ...failure("widget_not_found", 404), ...about };
    if (row.record_id !== item.record_id) return replaced(row, about);
    const isPlaced = row.x !== null;
    if (!isPlaced && placed !== true) {
      // It is out already, or hidden: only who still wants something of it here has to know.
      if (placed === undefined && (shown || namesPlace(item) || namesContent(item))) return { ...failure("widget_not_placed", 409), ...about };
      continue;
    }
    if (!isPlaced && placedOverlays(ctx, id).length >= WIDGET_PLACE_LIMIT) return { ...failure("widget_place_limit", 409), ...about };
    const today = placeOf(row);
    // Nobody can have moved what is only added now.
    const place = isPlaced ? mergePlace(today, item) : wantedPlace(DEFAULT_WIDGET_PLACE, item);
    if (!place) return { ...failure("revision_conflict", 409), ...about };
    const content = planWidgetContent(ctx, row, item, `widgets[${String(index)}]`, renamed);
    if ("ok" in content) return content;
    const { update } = content;
    const isMoved = !isPlaced || !isSamePlace(place, today);
    // What was here before keeps its eye with `auto`.
    const wish = shown === true ? "required" : shown === "auto" && !isPlaced ? "if_possible" : null;
    changes.push({ id, row, update, place: isMoved ? place : null,
      show: wish && !shownOverlays(ctx, id, now).includes(key) ? wish : null, hide: shown === false, takeOut: placed === false,
      isNews: isMoved && row.is_here === 1 || update !== null && row.shown_at !== null });
  }
  return changes;
}

/** The new text for the settings, null if Topfi is as wanted already. `size` is that of the scene at the end. */
function planTopfi(ctx: SaveContentContext, key: string, wanted: TopfiContentChange, size: Size): string | null | StoreFailure {
  const conflict: StoreFailure = { ...failure("revision_conflict", 409), kind: "topfi" };
  let moves = false;
  if (wanted.placed) {
    const move = planTopfiMove(ctx, key, wanted.from);
    if (!move.ok) return move;
    moves = move.moves;
  } else if (topfiOverlay(ctx) !== key) return conflict;
  const { x, foot, size: sw, subtitles } = topfiEmbed(parseJson(ctx.readKv("topfi")));
  const today = { x, y: foot - sw, sw };
  // Only whole pixels are stored, so they are what can be compared.
  const place = mergePlace(today, inPixels(wanted));
  if (!place) return conflict;
  if (isSamePlace(place, today)) return moves ? topfiSettingsIn(ctx, key, size) : null;
  const embed = topfiEmbedAt(place, subtitles);
  // Each number may be; together with those stored meanwhile they do not fit.
  return embed ? topfiSettingsIn(ctx, key, size, { embed }) : conflict;
}

function inPixels(change: PlaceChange): PlaceChange {
  return Object.fromEntries(FIELDS.flatMap((field) => {
    const named = change[field];
    return named ? [[field, { from: topfiPixels(field, named.from), to: topfiPixels(field, named.to) }]] : [];
  }));
}

function replaced({ revision, record_id }: { revision: number; record_id: string }, about: Pick<StoreFailure, "kind" | "id">): StoreFailure {
  return { ...failure("record_identity_conflict", 409), ...about, revision, record_id };
}

const isSameSize = (a: Size, b: Size): boolean => a.w === b.w && a.h === b.h;
const isSamePlace = (a: OverlayPlace, b: OverlayPlace): boolean => FIELDS.every((field) => a[field] === b[field]);

const namesPlace = (item: PlaceChange): boolean => FIELDS.some((field) => item[field] !== undefined);

/** `stored` with the named fields as wanted. */
function wantedPlace({ x, y, sw }: OverlayPlace, wanted: PlaceChange): OverlayPlace {
  return { x: wanted.x?.to ?? x, y: wanted.y?.to ?? y, sw: wanted.sw?.to ?? sw };
}

/** `wantedPlace`, or null if a named field is neither what its sender saw nor what they want. */
function mergePlace(stored: OverlayPlace, wanted: PlaceChange): OverlayPlace | null {
  const isFree = FIELDS.every((field) => {
    const change = wanted[field];
    return !change || stored[field] === change.from || stored[field] === change.to;
  });
  return isFree ? wantedPlace(stored, wanted) : null;
}

/** Everything that keeps the body from being a `SceneContent`. */
function contentProblems(body: Record<string, unknown>): Problem[] {
  const { size, alerts, widgets, topfi, rules } = body;
  if ([size, alerts, widgets, topfi, rules].every((part) => part === undefined)) return [{ field: "content", code: "required" }];
  return [
    ...(size === undefined ? [] : contentSizeProblems(size)),
    ...(alerts === undefined ? [] : alertListProblems(alerts)),
    ...(widgets === undefined ? [] : widgetListProblems(widgets)),
    ...(topfi === undefined ? [] : topfiProblems(topfi)),
    ...(rules === undefined ? [] : ruleListProblems(rules))
  ];
}

function contentSizeProblems(value: unknown): Problem[] {
  const isShaped = hasOnly(value, ["from", "to"]) && [value.from, value.to].every((size) =>
    hasOnly(size, ["w", "h"]) && isNumber(size.w) && isNumber(size.h));
  if (!isShaped) return [{ field: "size", code: "shape" }];
  return sizeProblems(value.to as Size).map(({ field, code }) => ({ field: `size.${field}`, code }));
}

/** An alert that is taken out has neither a switch nor a place there any more. */
function alertListProblems(list: unknown): Problem[] {
  const problems = listProblems("alerts", list, ALERT_LIMIT, "alert_limit", ["placed", "on"]);
  if (problems.length > 0) return problems;
  return (list as NonNullable<SceneContent["alerts"]>).flatMap((item, index) =>
    item.placed === false && (item.on !== undefined || namesPlace(item))
      ? [{ field: `alerts[${String(index)}].placed`, code: "mutually_exclusive" }] : []);
}

function widgetListProblems(list: unknown): Problem[] {
  const problems = listProblems("widgets", list, WIDGET_LIMIT, "widget_limit", ["placed"], ["shown", "content", "address"]);
  if (problems.length > 0) return problems;
  return (list as Array<Record<string, unknown>>).flatMap((item, index) => {
    const at = `widgets[${String(index)}]`;
    return [...shownProblems(at, item), ...contentShapeProblems(at, item)];
  });
}

/** `auto` is only for what is added. */
function shownProblems(at: string, { shown, placed }: Record<string, unknown>): Problem[] {
  if (shown === "auto") return placed === true ? [] : [{ field: `${at}.placed`, code: "required" }];
  return shown === undefined || typeof shown === "boolean" ? [] : [{ field: `${at}.shown`, code: "boolean" }];
}

/** `more`: keys that the caller checks. */
function listProblems(name: string, list: unknown, limit: number, limitCode: string, switches: readonly string[],
  more: readonly string[] = []): Problem[] {
  if (!Array.isArray(list)) return [{ field: name, code: "array_required" }];
  if (list.length > limit) return [{ field: name, code: limitCode }];
  const ids = new Set<unknown>();
  return (list as unknown[]).flatMap((item, index): Problem[] => {
    const at = `${name}[${String(index)}]`;
    if (!isRecord(item)) return [{ field: at, code: "object_required" }];
    const { id, record_id: recordId } = item;
    const isId = Number.isSafeInteger(id) && (id as number) > 0;
    const isTaken = ids.has(id);
    ids.add(id);
    return [
      ...unknownKeys(at, item, ["id", "record_id", ...switches, ...more, ...FIELDS]),
      ...(!isId ? [{ field: `${at}.id`, code: "id" }] : isTaken ? [{ field: `${at}.id`, code: "duplicate" }] : []),
      ...(typeof recordId === "string" && recordId !== "" ? [] : [{ field: `${at}.record_id`, code: "text" }]),
      ...switches.filter((key) => item[key] !== undefined && typeof item[key] !== "boolean").map((key) => ({ field: `${at}.${key}`, code: "boolean" })),
      ...placeProblems(at, item, isWidgetPlaceValue)
    ];
  });
}

function topfiProblems(value: unknown): Problem[] {
  if (!isRecord(value)) return [{ field: "topfi", code: "object_required" }];
  const problems = [...unknownKeys("topfi", value, ["placed", "from", ...FIELDS]), ...moveProblems(value),
    ...placeProblems("topfi", value, isTopfiPlaceValue)];
  if (problems.length > 0) return problems;
  const { y, sw } = inPixels(value);
  // Too low for its own size: nothing that is stored could make that fit.
  return y && sw && !topfiEmbedAt({ x: 0, y: y.to, sw: sw.to }, true) ? [{ field: "topfi", code: "range" }] : [];
}

/** `placed: true` and `from` only go together. */
function moveProblems({ placed, from }: Record<string, unknown>): Problem[] {
  if (placed === undefined && from === undefined) return [];
  if (placed !== true) return [{ field: "topfi.placed", code: "required" }];
  return typeof from === "string" && from !== "" ? [] : [{ field: "topfi.from", code: "text" }];
}

/** `from` only has to be a number: whatever is stored, it must be possible to change it. */
function placeProblems(at: string, value: Record<string, unknown>,
  isAllowed: (field: keyof OverlayPlace, value: unknown) => boolean): Problem[] {
  return FIELDS.flatMap((field): Problem[] => {
    const change = value[field];
    if (change === undefined) return [];
    if (!isFieldChange(change)) return [{ field: `${at}.${field}`, code: "shape" }];
    return isAllowed(field, change.to) ? [] : [{ field: `${at}.${field}`, code: "range" }];
  });
}

function isFieldChange(value: unknown): value is FieldChange {
  return hasOnly(value, ["from", "to"]) && isNumber(value.from) && isNumber(value.to);
}

function unknownKeys(at: string, value: Record<string, unknown>, allowed: readonly string[]): Problem[] {
  return Object.keys(value).filter((key) => !allowed.includes(key)).map((key) => ({ field: `${at}.${key}`, code: "unknown_key" }));
}

function isNumber(value: unknown): value is number {
  return numberInRange(value, -Number.MAX_VALUE, Number.MAX_VALUE);
}
