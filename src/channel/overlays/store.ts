import type { ChangeActor } from "../../shared/changes";
import { OVERLAY_LIMIT, OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, presetOf } from "../../shared/overlays";
import { createLinkId } from "../../crypto";
import { runsOnNewerSchema, type ChangeContext } from "../changes/context";
import { changeElement, changeElements, recordNamed } from "../changes/element";
import { raiseRevisionHighWater } from "../changes/revision";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, parseJson } from "../helpers";
import { failure, identityConflict, invalid, type ExpectedIdentity, type StoreFailure } from "../store-failure";
import { hideUnplacedWidgets } from "../widgets/scenes";
import { alertsIn } from "./alert-places";
import { MAIN_NAME_KEY, mainOverlayName, overlayExists, readOverlay, readOverlays, type Overlay, type OverlayContext } from "./read";
import { topfiOverlay } from "./topfi";

/*
 * Creates, changes and deletes the scenes of a channel, each with one entry in the history. If that entry cannot be
 * written, a `ChangeLogError` is thrown and nothing is changed. Nothing here sends a message, renews a token or plans an
 * alarm: what is left to do is said at each function, and it comes after the function has returned.
 */

export type OverlayStoreContext = ChangeContext & OverlayContext;

/** With `linkId`, which must not get into an answer but as part of the signed address. `revision`: null for the first scene. */
export interface StoredOverlay extends Overlay { revision: number | null }

export type OverlayResult<More = unknown> = { ok: true; overlay: StoredOverlay } & More | StoreFailure;

const NOT_FOUND = failure("overlay_not_found", 404);

/** The first scene and then the further ones, the oldest first. */
export function listOverlays(ctx: OverlayStoreContext): StoredOverlay[] {
  return readOverlays(ctx).map(({ key }) => readStored(ctx, key)!);
}

/**
 * Creates a scene, empty or with all that is in the scene `copy_of`: the alerts that are switched on there and the widgets,
 * each at the same place in percent. No widget is shown in it. The revisions of alerts and widgets stay as they are, because
 * a copy overwrites nothing that somebody may be editing.
 *
 * Afterwards: renew the tokens (`refreshOverlayTokens`), then `nextWake()`.
 */
export function createOverlay(ctx: OverlayStoreContext, input: { name: unknown; w: unknown; h: unknown; copy_of?: unknown },
  actor: ChangeActor, now: number): OverlayResult {
  const { w, h, copy_of: source } = input;
  const name = trimmed(input.name);
  const problems = [...nameProblems(ctx, name, null), ...sizeProblems({ w, h })];
  if (problems.length > 0) return invalid(problems);
  if (source !== undefined && !(typeof source === "string" && overlayExists(ctx, source))) return NOT_FOUND;
  if (readOverlays(ctx).length >= OVERLAY_LIMIT) return failure("overlay_limit", 409);

  const key = crypto.randomUUID();
  const alerts = source === undefined ? [] : alertsIn(ctx, source);
  const widgets = source === undefined ? [] : ctx.sql.exec<{ record_id: string }>(
    `SELECT record_id FROM widget JOIN widget_place AS place ON place.widget_id = widget.id
     WHERE place.overlay = ? ORDER BY widget.id`, source).toArray();
  const elements = [{ kind: "overlay" as const, key }, ...alerts.map(({ recordId }) => ({ kind: "alert" as const, key: recordId })),
    ...widgets.map((widget) => ({ kind: "widget" as const, key: widget.record_id }))];
  ctx.transaction(() => changeElements(ctx, { elements, action: "create", actor, now }, () => {
    insertOverlay(ctx, { key, name, w: w as number, h: h as number }, now);
    for (const { recordId, place } of alerts) {
      ctx.sql.exec(`INSERT INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on") VALUES (?, ?, ?, ?, ?, 1)`,
        key, recordId, place.x, place.y, place.sw);
    }
    if (source !== undefined) ctx.sql.exec(`INSERT INTO widget_place (widget_id, overlay, x, y, sw)
      SELECT widget_id, ?, x, y, sw FROM widget_place WHERE overlay = ? AND widget_id IN (SELECT id FROM widget)`, key, source);
  }));
  return { ok: true, overlay: readStored(ctx, key)! };
}

/** Only the row of an empty scene with a new address, for the transaction of the caller. Everything is checked before. */
export function insertOverlay({ sql }: Pick<ChangeContext, "sql">, { key, name, w, h }: Pick<Overlay, "key" | "name" | "w" | "h">,
  now: number): void {
  sql.exec("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    key, name, w, h, createLinkId(), now);
}

/**
 * Changes only what `patch` names; the places in the scene are in percent and stay. The first scene has only its name here,
 * because its size is a setting. It has no revision either, so `expected_revision` and `expected_record_id` do not count.
 *
 * `bumpTopfiVersion` is called in the transaction if the size changes and Topfi is in this scene.
 *
 * Afterwards, only if it is `resized`: send its pages their widgets, which carry the size of the scene (`sendWidgets`), and
 * the settings of Topfi if that is in this scene.
 */
export function updateOverlay(ctx: OverlayStoreContext, key: string,
  patch: { name?: unknown; w?: unknown; h?: unknown } & ExpectedIdentity, actor: ChangeActor, now: number,
  bumpTopfiVersion?: () => void): OverlayResult<{ resized: boolean }> {
  const before = readStored(ctx, key);
  if (!before) return NOT_FOUND;
  const conflict = before.revision === null ? null : identityConflict({ revision: before.revision, record_id: key }, patch);
  if (conflict) return conflict;
  const isMain = key === MAIN_OVERLAY;
  const name = patch.name === undefined ? before.name : trimmed(patch.name);
  const { w = before.w, h = before.h } = patch;
  const problems = [...(patch.name === undefined ? [] : nameProblems(ctx, name, key)),
    ...(isMain ? (["w", "h"] as const).filter((field) => patch[field] !== undefined).map((field) => ({ field, code: "unknown_key" }))
      : sizeProblems({ w, h }))];
  if (problems.length > 0) return invalid(problems);

  const resized = w !== before.w || h !== before.h;
  ctx.transaction(() => {
    changeElement(ctx, { kind: "overlay", key, actor, now }, () => {
      if (isMain) ctx.writeKv(MAIN_NAME_KEY, name);
      else ctx.sql.exec("UPDATE overlay SET name = ?, w = ?, h = ?, updated_at = ?, revision = revision + 1 WHERE record_id = ?",
        name, w as number, h as number, now, key);
    });
    if (resized && topfiOverlay(ctx) === key) bumpTopfiVersion?.();
  });
  return { ok: true, overlay: readStored(ctx, key)!, resized };
}

/**
 * Only writes the size of a scene and raises the revision it is protected by: that of the settings for the first scene. For
 * the transaction of the caller, who has checked everything; see `updateOverlay` for what else there is to do.
 */
export function writeOverlaySize(ctx: OverlayStoreContext, key: string, { w, h }: { w: number; h: number }, now: number): void {
  if (key === MAIN_OVERLAY) {
    const config = parseJson(ctx.readKv("config"));
    writeConfig(ctx, { ...(isRecord(config) ? config : {}), alert_box: { preset: presetOf(w, h), w, h } });
  } else ctx.sql.exec("UPDATE overlay SET w = ?, h = ?, updated_at = ?, revision = revision + 1 WHERE record_id = ?", w, h, now, key);
}

/** Replaces the settings in `config` and raises their revision. */
export function writeConfig({ readKv, writeKv }: Pick<ChangeContext, "readKv" | "writeKv">, config: Record<string, unknown>): void {
  writeKv("config", JSON.stringify(config));
  writeKv("settings_revision", String(Number(readKv("settings_revision") ?? 1) + 1));
}

/**
 * Gives a further scene a new link id; the old address is dead at once, for pages, sockets and media. Not for the first
 * scene: the caller sends that one to `rotateLink`. The address is no content, so the revision stays.
 *
 * Afterwards: renew the tokens (`refreshOverlayTokens`) and close the sockets of this scene with `link_rotated`, then
 * `nextWake()`.
 */
export function rotateOverlayLink(ctx: OverlayStoreContext, key: string, actor: ChangeActor, now: number): OverlayResult {
  const overlay = key === MAIN_OVERLAY ? null : readStored(ctx, key);
  if (!overlay) return NOT_FOUND;
  ctx.transaction(() => {
    ctx.sql.exec("UPDATE overlay SET link_id = ? WHERE record_id = ?", createLinkId(), key);
    recordNamed(ctx, { kind: "link", key, name: overlay.name, action: "rotate", actor, now });
  });
  return { ok: true, overlay: readStored(ctx, key)! };
}

/**
 * Deletes a scene and hides the widgets there. The places of alerts and widgets stay, so that they count again once the scene
 * is brought back, and no state of an alert or a widget changes. Returns the scene as it was.
 *
 * Afterwards: renew the tokens (`refreshOverlayTokens`) and close the sockets of this scene; `sendWidgets` if anything is
 * `hidden`; `nextWake()` in any case, because an alert that waits may have no scene left, and no socket needs to have closed.
 */
export function deleteOverlay(ctx: OverlayStoreContext, key: string, expected: ExpectedIdentity, actor: ChangeActor,
  now: number): OverlayResult<{ hidden: boolean }> {
  if (key === MAIN_OVERLAY) return failure("overlay_required", 409);
  if (runsOnNewerSchema(ctx)) return failure("delete_locked", 503);
  const overlay = readStored(ctx, key);
  if (!overlay) return NOT_FOUND;
  const revision = overlay.revision!;
  const conflict = identityConflict({ revision, record_id: key }, expected);
  if (conflict) return conflict;
  if (topfiOverlay(ctx) === key) return failure("topfi_inside", 409);
  let hidden = false;
  ctx.transaction(() => changeElement(ctx, { kind: "overlay", key, actor, now }, () => {
    raiseRevisionHighWater(ctx, revision);
    ctx.sql.exec("DELETE FROM overlay WHERE record_id = ?", key);
    hidden = hideUnplacedWidgets(ctx, null);
  }));
  return { ok: true, overlay, hidden };
}

function readStored(ctx: OverlayStoreContext, key: string): StoredOverlay | null {
  const overlay = readOverlay(ctx, key);
  if (!overlay) return null;
  return { ...overlay, revision: key === MAIN_OVERLAY ? null
    : ctx.sql.exec<{ revision: number }>("SELECT revision FROM overlay WHERE record_id = ?", key).one().revision };
}

/** Empty for anything that is no text, which no scene may be called. */
function trimmed(name: unknown): string {
  return typeof name === "string" ? name.trim() : "";
}

/** Taken names are asked for beforehand, so that no other error can look like one. A row of an unknown scene takes one too. */
function nameProblems(ctx: OverlayStoreContext, name: string, ownKey: string | null): Array<{ field: string; code: string }> {
  if (name.length === 0 || name.length > OVERLAY_NAME_MAX) return [{ field: "name", code: "text" }];
  const others = ctx.sql.exec<{ record_id: string }>("SELECT record_id FROM overlay WHERE name = ?", name).toArray();
  const isTaken = others.some((other) => other.record_id !== ownKey) || (ownKey !== MAIN_OVERLAY && name === mainOverlayName(ctx));
  return isTaken ? [{ field: "name", code: "duplicate" }] : [];
}

export function sizeProblems(size: { w: unknown; h: unknown }): Array<{ field: string; code: string }> {
  return (["w", "h"] as const).filter((field) => {
    const value = size[field];
    return !Number.isInteger(value) || (value as number) < OVERLAY_SIZE_MIN || (value as number) > OVERLAY_SIZE_MAX;
  }).map((field) => ({ field, code: "range" }));
}
