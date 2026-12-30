import type { ChangeActor } from "../../shared/changes";
import type { TextImageSettings } from "../../shared/text-image";
import {
  DEFAULT_WIDGET_PLACE, validateWidgetPlace, WIDGET_LIMIT, WIDGET_NAME_MAX, WIDGET_PLACE_LIMIT, widgetKindInfo,
  type WidgetKindInfo, type WidgetPlace, type WidgetView
} from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { changeElement } from "../changes/element";
import { tableLookup, type ReferenceLookup } from "../changes/lookup";
import { nextRestoredRevision, raiseRevisionHighWater } from "../changes/revision";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { overlayWidgetOutdated } from "../overlay-caps";
import { overlayExists, readOverlays } from "../overlays/read";
import { failure, identityConflict, invalid, type ExpectedIdentity, type StoreFailure } from "../store-failure";
import { widgetChatState } from "./chat-state";
import type { WidgetContext } from "./context";
import { serverKind } from "./kinds";
import { currentData, writeHidden } from "./live";
import { hideUnplacedWidgets, placedOverlays, readWidgetScenes } from "./scenes";

/** `hasHidden`: the change took the widget out of a scene that showed it, so the pages need to hear of it. */
export type WidgetResult = { ok: true; widget: WidgetView; hasHidden?: boolean } | StoreFailure;

type WidgetRow = {
  id: number; record_id: string; kind: string; name: string; settings: string; revision: number;
  x: number | null; y: number | null; sw: number | null; shown_at: number | null; hide_at: number | null;
  data: string | null;
  /** Whether the widget is shown in the scene it was read for. */
  is_here: number;
};

/** Whether a widget of this kind may be created, on every way that creates one. */
export function widgetKindUsable(kind: string, testMode: boolean): boolean {
  const info = widgetKindInfo(kind);
  return info !== null && (info.available || testMode);
}

/** The text for `widget.settings`. Its `v` stays in the database: nothing outside of it carries one. */
export function encodeWidgetSettings(info: Pick<WidgetKindInfo, "v">, settings: Record<string, unknown>): string {
  return JSON.stringify({ ...settings, v: info.v });
}

/** The way back; null for a text that is no object. Without `v` it is version 1. */
export function decodeWidgetSettings(text: string): { v: number; settings: Record<string, unknown> } | null {
  const stored = parseJson(text);
  if (!isRecord(stored)) return null;
  const { v, ...settings } = stored;
  return { v: typeof v === "number" ? v : 1, settings };
}

export function listWidgets(ctx: WidgetContext): WidgetView[] {
  const view = widgetViews(ctx, null);
  return readWidgets(ctx, null).map(view);
}

export function createWidget(ctx: WidgetContext, input: { kind: string; name: string; settings?: unknown },
  actor: ChangeActor, now: number): WidgetResult {
  const info = widgetKindInfo(input.kind);
  if (!info) return failure("widget_kind_unknown", 400);
  if (!widgetKindUsable(input.kind, ctx.testMode)) return failure("widget_kind_unavailable", 409);
  const name = input.name.trim();
  const nameIssue = nameProblem(ctx, name, null);
  if (nameIssue) return nameIssue;
  const settings = input.settings === undefined ? { ok: true as const, settings: info.defaults() } : info.validate(input.settings);
  if (!settings.ok) return invalid(settings.fields);
  const missing = missingImages(ctx, info.kind, settings.settings);
  if (missing.length > 0) return invalid(missing);
  const kinds = ctx.sql.exec<{ kind: string }>("SELECT kind FROM widget").toArray();
  if (kinds.length >= WIDGET_LIMIT) return failure("widget_limit", 409);
  if (kinds.filter(({ kind }) => kind === info.kind).length >= info.max) {
    return failure(info.max > 1 ? "widget_kind_limit" : "widget_kind_taken", 409);
  }

  const recordId = crypto.randomUUID();
  let id = 0;
  ctx.transaction(() => changeElement(ctx, { kind: "widget", key: recordId, actor, now }, () => {
    // The id can be that of a deleted widget, so the revision has to be one the channel never had.
    id = ctx.sql.exec<{ id: number }>(
      "INSERT INTO widget (record_id, kind, name, settings, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      recordId, info.kind, name, encodeWidgetSettings(info, settings.settings), nextRestoredRevision(ctx), now).one().id;
    writePlace(ctx, id, MAIN_OVERLAY, DEFAULT_WIDGET_PLACE);
  }));
  return { ok: true, widget: readView(ctx, id) };
}

/**
 * Changes only what `patch` names. Settings are replaced as a whole. `place` is the place in the scene `overlay`, without
 * one in the first. Null takes the widget out of that scene, which has to be named: without `overlay` it is refused.
 */
export function updateWidget(ctx: WidgetContext, id: number,
  patch: { name?: string; settings?: unknown; place?: unknown; overlay?: unknown } & ExpectedIdentity, actor: ChangeActor, now: number): WidgetResult {
  const row = readWidgets(ctx, id)[0];
  if (!row) return failure("widget_not_found", 404);
  const conflict = identityConflict(row, patch);
  if (conflict) return conflict;
  const overlay = patch.overlay === undefined ? MAIN_OVERLAY : typeof patch.overlay === "string" ? patch.overlay : "";
  if (!overlayExists(ctx, overlay)) return failure("overlay_not_found", 404);
  const name = patch.name === undefined ? row.name : patch.name.trim();
  const nameIssue = patch.name === undefined ? null : nameProblem(ctx, name, id);
  if (nameIssue) return nameIssue;
  let settings = row.settings;
  if (patch.settings !== undefined) {
    const info = widgetKindInfo(row.kind);
    if (!info) return failure("widget_kind_unknown", 400);
    const checked = info.validate(patch.settings);
    if (!checked.ok) return invalid(checked.fields);
    const missing = missingImages(ctx, info.kind, checked.settings);
    if (missing.length > 0) return invalid(missing);
    settings = encodeWidgetSettings(info, checked.settings);
  }
  const takesOut = patch.place === null && patch.overlay !== undefined;
  const place = patch.place === undefined || takesOut ? null : validateWidgetPlace(patch.place);
  if (patch.place !== undefined && !takesOut && place === null) return invalid([{ field: "place", code: "range" }]);
  if (place) {
    const placed = placedOverlays(ctx, id);
    if (!placed.includes(overlay) && placed.length >= WIDGET_PLACE_LIMIT) return failure("widget_place_limit", 409);
  }

  let hasHidden = false;

  ctx.transaction(() => changeElement(ctx, { kind: "widget", key: row.record_id, actor, now }, () => {
    ctx.sql.exec(`UPDATE widget SET name = ?, settings = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND record_id = ?`, name, settings, now, id, row.revision, row.record_id);
    if (place) writePlace(ctx, id, overlay, place);
    if (takesOut) hasHidden = removePlace(ctx, id, overlay);
  }));
  return { ok: true, widget: readView(ctx, id), ...(hasHidden ? { hasHidden } : {}) };
}

/** Returns the widget as it was. */
export function deleteWidget(ctx: WidgetContext, id: number, expected: ExpectedIdentity, actor: ChangeActor,
  now: number): WidgetResult {
  const row = readWidgets(ctx, id)[0];
  if (!row) return failure("widget_not_found", 404);
  const conflict = identityConflict(row, expected);
  if (conflict) return conflict;
  // Its places are read now, the round in memory only once the widget is gone, which drops it.
  const view = widgetViews(ctx, id);
  ctx.transaction(() => changeElement(ctx, { kind: "widget", key: row.record_id, actor, now }, () => {
    removeWidgetRows(ctx, id, row.revision);
  }));
  return { ok: true, widget: view(row) };
}

/**
 * Removes a widget with its places, and hides it. `revision` is its last one: no later widget with this id gets it.
 * Checks nothing. Call it inside the transaction that records the deletion.
 */
export function removeWidgetRows(ctx: Pick<ChangeContext, "sql" | "readKv" | "writeKv">, id: number, revision: number): void {
  raiseRevisionHighWater(ctx, revision);
  writeHidden(ctx, id);
  ctx.sql.exec("DELETE FROM widget_place WHERE widget_id = ?", id);
  ctx.sql.exec("DELETE FROM widget WHERE id = ?", id);
}

/** Whether the channel has to read its chat for a widget, shown or not: it may be shown by a command. */
export function hasChatWidget(ctx: Pick<ChangeContext, "sql">): boolean {
  return ctx.sql.exec<{ kind: string }>("SELECT DISTINCT kind FROM widget").toArray()
    .some(({ kind }) => widgetKindInfo(kind)?.needsChat === true);
}

/**
 * All widgets, or the one with this id, with the place they have in a scene. `is_here` follows `scenes.ts`: a run without any
 * row that counts is shown in the first scene.
 */
export function readWidgets(ctx: Pick<ChangeContext, "sql">, id: number | null, overlay: string = MAIN_OVERLAY): WidgetRow[] {
  return ctx.sql.exec<WidgetRow>(
    `SELECT widget.id, widget.record_id, widget.kind, widget.name, widget.settings, widget.revision,
       place.x, place.y, place.sw, live.shown_at, live.hide_at, live.data,
       place.overlay IS NOT NULL AND live.shown_at IS NOT NULL AND (here.overlay IS NOT NULL OR place.overlay = '${MAIN_OVERLAY}' AND
         NOT EXISTS (SELECT 1 FROM widget_live_overlay AS run WHERE run.widget_id = widget.id AND run.run_at = live.shown_at)) AS is_here
     FROM widget LEFT JOIN widget_place AS place ON place.widget_id = widget.id AND place.overlay = ?
       LEFT JOIN widget_live AS live ON live.widget_id = widget.id
       LEFT JOIN widget_live_overlay AS here
         ON here.widget_id = widget.id AND here.overlay = place.overlay AND here.run_at = live.shown_at
     ${id === null ? "" : "WHERE widget.id = ?"} ORDER BY widget.id`, overlay, ...(id === null ? [] : [id])).toArray();
}

/** Where the widget is, or where a new one would be if the place is missing. */
export function placeOf({ x, y, sw }: Pick<WidgetRow, "x" | "y" | "sw">): WidgetPlace {
  return x === null || y === null || sw === null ? { ...DEFAULT_WIDGET_PLACE } : { x, y, sw };
}

/** Turns rows of `readWidgets` into what the API delivers. Call it with the id of the rows, or with null for all. */
function widgetViews(ctx: WidgetContext, only: number | null): (row: WidgetRow) => WidgetView {
  const scenesOf = readWidgetScenes(ctx, readOverlays(ctx).map(({ key }) => key), only);
  let dataOf: ReturnType<typeof currentData> | undefined;
  const owners = new Map<string, WebSocket | null>();
  const ownerOf = (overlay: string): WebSocket | null => {
    if (!owners.has(overlay)) owners.set(overlay, ctx.overlayOwner(overlay));
    return owners.get(overlay)!;
  };
  return (row) => {
    const { id, record_id, revision, kind, name, shown_at, hide_at } = row;
    const { places, shownIn } = scenesOf(id);
    dataOf ??= currentData(ctx);
    return {
      id, record_id, revision, kind, name, settings: decodeWidgetSettings(row.settings)?.settings ?? {},
      place: placeOf(row), places, shown_in: shownIn,
      // Of the data only the notice: the rest is not meant for anybody outside.
      live: shown_at === null || hide_at === null ? null : { shown_at, hide_at, notice: serverKind(kind).notice(dataOf(row)) },
      chat: widgetChatState(ctx, kind),
      overlay_outdated: shownIn.some((overlay) => overlayWidgetOutdated(ownerOf(overlay), kind))
    };
  };
}

function readView(ctx: WidgetContext, id: number): WidgetView {
  return widgetViews(ctx, id)(readWidgets(ctx, id)[0]!);
}

/** Only the place; the revision is raised by the caller, here and below. */
export function writePlace(ctx: Pick<ChangeContext, "sql">, id: number, overlay: string, place: WidgetPlace): void {
  ctx.sql.exec(`INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (widget_id, overlay) DO UPDATE SET x = excluded.x, y = excluded.y, sw = excluded.sw`,
  id, overlay, place.x, place.y, place.sw);
}

/** Takes the widget out of a scene and hides it there. Returns whether it was shown there. */
export function removePlace(ctx: Pick<ChangeContext, "sql">, id: number, overlay: string): boolean {
  ctx.sql.exec("DELETE FROM widget_place WHERE widget_id = ? AND overlay = ?", id, overlay);
  return hideUnplacedWidgets(ctx, id);
}

/** For a change of its places alone. */
export function raiseWidgetRevision(ctx: Pick<ChangeContext, "sql">, id: number, now: number): void {
  ctx.sql.exec("UPDATE widget SET updated_at = ?, revision = revision + 1 WHERE id = ?", now, id);
}

/** Taken names are asked for beforehand, so that no other error can look like one. */
function nameProblem(ctx: Pick<ChangeContext, "sql">, name: string, ownId: number | null): StoreFailure | null {
  if (name.length === 0 || name.length > WIDGET_NAME_MAX) return invalid([{ field: "name", code: "text" }]);
  const others = ctx.sql.exec<{ id: number }>("SELECT id FROM widget WHERE name = ?", name).toArray();
  return others.some((other) => other.id !== ownId) ? invalid([{ field: "name", code: "duplicate" }]) : null;
}

/** Every item whose medium is missing, in the trash or no image. The channel has a row for each it may use, own or not. */
function missingImages(ctx: Pick<ChangeContext, "sql" | "readKv">, kind: string,
  settings: Record<string, unknown>): Array<{ field: string; code: string }> {
  return fieldsWithoutImage(kind, settings, tableLookup(ctx, () => []).mediaKind)
    .map((field) => ({ field, code: "media_missing" }));
}

/** The field of every medium in validated settings that is no image, going by `mediaKind`. */
export function fieldsWithoutImage(kind: string, settings: Record<string, unknown>,
  mediaKind: ReferenceLookup["mediaKind"]): string[] {
  if (kind !== "text_image") return [];
  return (settings as unknown as TextImageSettings).items.flatMap(({ media_id }, index) =>
    media_id === null || mediaKind(media_id) === "image" ? [] : [`items[${String(index)}].media_id`]);
}
