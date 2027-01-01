import type { ChangeActor, ChangeActorRole } from "../../shared/changes";
import {
  SCENE_RULE_LIMIT, SCENE_RULE_TYPES, type OverlayInfo, type SceneContent, type SceneContentResult, type SceneRule
} from "../../shared/overlays";
import { RULE_NAME_MAX } from "../../shared/types";
import { WIDGET_LIMIT } from "../../shared/widgets";
import { AuthorizationError } from "../changes/authorize";
import { ALERT_LIMIT, MAIN_OVERLAY, WIDGET_REQUEST_BYTES } from "../constants";
import { socketOverlay } from "../delivery";
import { apiError, apiJson, apiValidation, closeSocket, noStoreHeaders, readApiJson } from "../helpers";
import type { StoreFailure } from "../store-failure";
import type { PreparedTopfi } from "../topfi";
import { sendWidgets } from "../widgets/live";
import { widgetCountIn } from "../widgets/scenes";
import { alertCountIn } from "./alert-places";
import { moveTopfi } from "./move-topfi";
import { saveContent, type SaveContentContext } from "./save-content";
import { countPages } from "./status";
import { createOverlay, deleteOverlay, listOverlays, rotateOverlayLink, updateOverlay, type StoredOverlay } from "./store";
import { topfiOverlay } from "./topfi";

const OVERLAY_REQUEST_BYTES = 2 * 1024;
const CONTENT_REQUEST_BYTES = contentRequestBytes();

export interface OverlayRouteContext extends SaveContentContext {
  /**
   * Asks the directory a second time who acts, before what cannot be taken back with a role that was taken away; throws an
   * `AuthorizationError`.
   */
  confirmRole(actor: ChangeActor, roles: readonly ChangeActorRole[]): Promise<ChangeActor>;
  refreshOverlayTokens(): Promise<void>;
  /** Brings the open pages in line with the settings of Topfi. */
  notifyTopfi(prepared?: PreparedTopfi | null): void;
}

/** A scene as the object answers it. The Worker adds the address, which never leaves the object, nor does the link id. */
export type StoredOverlayInfo = Omit<OverlayInfo, "url">;

/**
 * The routes for scenes, for what is in them and for the scene of Topfi, or null for any other path. The caller plans
 * the alarm after a write; the tokens of the scenes are renewed by then. The first scene is not rotated here but by
 * `rotateLink`.
 */
export async function handleOverlayRoute(ctx: OverlayRouteContext, request: Request, path: string,
  actor: ChangeActor): Promise<Response | null> {
  if (path === "/overlays" && request.method === "GET") {
    const describe = describer(ctx);
    return apiJson({ overlays: listOverlays(ctx).map(describe) });
  }
  if (path === "/overlays" && request.method === "POST") {
    const body = await readBody(request, ["name", "w", "h", "copy_of"]);
    if (body instanceof Response) return body;
    const made = createOverlay(ctx, { name: body.name, w: body.w, h: body.h, copy_of: body.copy_of }, actor, Date.now());
    if (!made.ok) return refuse(made);
    await ctx.refreshOverlayTokens();
    return apiJson(describer(ctx)(made.overlay), 201);
  }
  if (path === "/topfi/overlay" && request.method === "PUT") {
    const body = await readBody(request, ["overlay", "expected"]);
    if (body instanceof Response) return body;
    const { overlay, expected } = body;
    if (expected !== undefined && (typeof expected !== "string" || expected === "")) {
      return apiValidation([{ field: "expected", code: "text" }]);
    }
    const moved = moveTopfi(ctx, overlay, actor, Date.now(), expected);
    if (!moved.ok) return refuse(moved);
    if (moved.moved) ctx.notifyTopfi();
    return apiJson({ overlay: moved.overlay });
  }
  const overlay = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})$/u);
  if (overlay && request.method === "PUT") {
    const body = await readBody(request, ["name", "expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const key = overlay[1]!;
    const changed = updateOverlay(ctx, key, { name: body.name, expected_revision: body.expected_revision,
      expected_record_id: body.expected_record_id }, actor, Date.now());
    if (!changed.ok) return refuse(changed);
    return apiJson(describer(ctx)(changed.overlay));
  }
  if (overlay && request.method === "DELETE") {
    const body = await readBody(request, ["expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const key = overlay[1]!;
    // The last `await` before the transaction, here and below.
    const person = await confirm(ctx, actor, ["owner", "manager", "admin"]);
    if (person instanceof Response) return person;
    const expected = { expected_revision: body.expected_revision, expected_record_id: body.expected_record_id };
    const deleted = deleteOverlay(ctx, key, expected, person, Date.now());
    if (!deleted.ok) return refuse(deleted);
    closePages(ctx, key);
    if (deleted.hidden) sendWidgets(ctx);
    await ctx.refreshOverlayTokens();
    return done();
  }
  const content = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})\/content$/u);
  if (content && request.method === "PUT") {
    const body = await readBody(request, ["size", "alerts", "widgets", "topfi", "rules"], CONTENT_REQUEST_BYTES);
    if (body instanceof Response) return body;
    const saved = await saveContent(ctx, content[1]!, body, actor);
    if (!saved.ok) return refuse(saved);
    return saved.notShown === null ? done() : apiJson({ not_shown: saved.notShown } satisfies SceneContentResult);
  }
  const rotate = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})\/rotate$/u);
  if (rotate && request.method === "POST") {
    const key = rotate[1]!;
    const owner = await confirm(ctx, actor, ["owner", "admin"]);
    if (owner instanceof Response) return owner;
    if (ctx.isSuspended()) return apiError("channel_not_active", 409);
    const rotated = rotateOverlayLink(ctx, key, owner, Date.now());
    if (!rotated.ok) return refuse(rotated);
    closePages(ctx, key);
    await ctx.refreshOverlayTokens();
    return done();
  }
  return null;
}

/**
 * The longest text of a `SceneContent`: as many alerts and widgets as there can be, each with everything it can have, for
 * each widget `WIDGET_REQUEST_BYTES` for `content` and `address`, and as many rules as a request takes. So whatever is valid
 * fits, and what is too long for a widget is refused for that widget.
 */
function contentRequestBytes(): number {
  // No number has a longer text in JSON.
  const number = -0.000_001_234_567_890_123_456_7;
  const change = { from: number, to: number };
  const place = { x: change, y: change, sw: change };
  const element = { id: Number.MAX_SAFE_INTEGER, record_id: "0".repeat(36), placed: false, ...place };
  const size = { w: number, h: number };
  // No key of a scene is longer than the routes take.
  const topfi = { ...place, placed: true as const, from: "0".repeat(40) };
  // No character takes more in JSON than one that has to be escaped.
  const rule: SceneRule = { record_id: element.record_id, name: "\u0001".repeat(RULE_NAME_MAX),
    event_type: SCENE_RULE_TYPES.reduce((long, type) => type.length > long.length ? type : long),
    alert: { id: element.id, record_id: element.record_id } };
  const longest: SceneContent = { size: { from: size, to: size }, alerts: Array(ALERT_LIMIT).fill({ ...element, on: false }),
    widgets: Array(WIDGET_LIMIT).fill({ ...element, shown: "auto" }), topfi, rules: Array(SCENE_RULE_LIMIT).fill(rule) };
  return JSON.stringify(longest).length + WIDGET_LIMIT * WIDGET_REQUEST_BYTES;
}

/** Turns stored scenes into what a client may see of them: only what is named here. */
function describer(ctx: OverlayRouteContext): (overlay: StoredOverlay) => StoredOverlayInfo {
  const pages = countPages(ctx.widgetSockets());
  const topfi = topfiOverlay(ctx);
  return ({ key, revision, name, w, h }) => ({ key, record_id: key === MAIN_OVERLAY ? null : key, revision, name, w, h,
    alerts: alertCountIn(ctx, key), widgets: widgetCountIn(ctx, key), topfi: key === topfi, connected: pages.get(key) ?? 0 });
}

/** For a scene whose address is dead. Its pages clear themselves and do not come back. */
function closePages(ctx: OverlayRouteContext, key: string): void {
  for (const socket of ctx.widgetSockets()) if (socketOverlay(socket) === key) closeSocket(socket, "link_rotated");
}

async function confirm(ctx: OverlayRouteContext, actor: ChangeActor,
  roles: readonly ChangeActorRole[]): Promise<ChangeActor | Response> {
  try { return await ctx.confirmRole(actor, roles); } catch (error) {
    if (error instanceof AuthorizationError) return apiError(error.code, error.status);
    throw error;
  }
}

async function readBody(request: Request, allowed: readonly string[], maxBytes = OVERLAY_REQUEST_BYTES):
Promise<Record<string, unknown> | Response> {
  const parsed = await readApiJson(request, maxBytes);
  if (!parsed.ok) return apiError(parsed.error, parsed.status);
  const unknown = Object.keys(parsed.value).find((key) => !allowed.includes(key));
  return unknown === undefined ? parsed.value : apiValidation([{ field: unknown, code: "unknown_key" }]);
}

function done(): Response {
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}

function refuse({ error, status, fields, kind, id, part, revision, record_id }: StoreFailure): Response {
  return apiError(error, status, { fields, kind, id, part, revision, record_id });
}
