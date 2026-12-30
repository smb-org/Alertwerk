import type { ChangeActor } from "../../shared/changes";
import type { OverlayInfo } from "../../shared/overlays";
import { AuthorizationError } from "../changes/authorize";
import { MAIN_OVERLAY } from "../constants";
import { socketOverlay } from "../delivery";
import { apiError, apiJson, apiValidation, closeSocket, noStoreHeaders, readApiJson } from "../helpers";
import type { StoreFailure } from "../store-failure";
import type { PreparedTopfi } from "../topfi";
import { sendWidgets } from "../widgets/live";
import { widgetCountIn } from "../widgets/scenes";
import { alertCountIn } from "./alert-places";
import { moveTopfi } from "./move-topfi";
import { placeAlerts } from "./place-alerts";
import { saveContent, type SaveContentContext } from "./save-content";
import { countPages } from "./status";
import { createOverlay, deleteOverlay, listOverlays, rotateOverlayLink, updateOverlay, type StoredOverlay } from "./store";
import { topfiOverlay } from "./topfi";

const OVERLAY_REQUEST_BYTES = 2 * 1024;
/** An alert takes at most about 250 bytes with all its numbers at full length, and a request may name `ALERT_LIMIT` of them. */
const PLACES_REQUEST_BYTES = 32 * 1024;
/** Here such an alert takes at most about 350 bytes, because every number comes with the one before. */
const CONTENT_REQUEST_BYTES = 64 * 1024;

export interface OverlayRouteContext extends SaveContentContext {
  /** Asks the directory a second time who acts, for what managers may not do; throws an `AuthorizationError`. */
  confirmOwner(actor: ChangeActor): Promise<ChangeActor>;
  refreshOverlayTokens(): Promise<void>;
  /** Brings the open pages in line with the settings of Topfi. */
  notifyTopfi(prepared?: PreparedTopfi | null): void;
}

/** A scene as the object answers it. The Worker adds the address, which never leaves the object, nor does the link id. */
export type StoredOverlayInfo = Omit<OverlayInfo, "url">;

/**
 * The routes for scenes, for the alerts in them and for the scene of Topfi, or null for any other path. The caller plans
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
  if (path === "/alerts/places" && request.method === "PUT") {
    const body = await readBody(request, ["overlay", "alerts"], PLACES_REQUEST_BYTES);
    if (body instanceof Response) return body;
    const placed = placeAlerts(ctx, { overlay: body.overlay, alerts: body.alerts }, actor, Date.now());
    return placed.ok ? apiJson({ alerts: placed.alerts }) : refuse(placed);
  }
  if (path === "/topfi/overlay" && request.method === "PUT") {
    const body = await readBody(request, ["overlay"]);
    if (body instanceof Response) return body;
    const moved = moveTopfi(ctx, body.overlay, actor, Date.now());
    if (!moved.ok) return refuse(moved);
    if (moved.moved) ctx.notifyTopfi();
    return apiJson({ overlay: moved.overlay });
  }
  const overlay = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})$/u);
  if (overlay && request.method === "PUT") {
    const body = await readBody(request, ["name", "w", "h", "expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const key = overlay[1]!;
    const changed = updateOverlay(ctx, key, { name: body.name, w: body.w, h: body.h, expected_revision: body.expected_revision,
      expected_record_id: body.expected_record_id }, actor, Date.now(), () => { ctx.bumpTopfiVersion(); });
    if (!changed.ok) return refuse(changed);
    if (changed.resized) {
      sendWidgets(ctx);
      if (topfiOverlay(ctx) === key) ctx.notifyTopfi();
    }
    return apiJson(describer(ctx)(changed.overlay));
  }
  if (overlay && request.method === "DELETE") {
    const body = await readBody(request, ["expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const key = overlay[1]!;
    // The last `await` before the transaction, here and below.
    const owner = await confirm(ctx, actor);
    if (owner instanceof Response) return owner;
    const expected = { expected_revision: body.expected_revision, expected_record_id: body.expected_record_id };
    const deleted = deleteOverlay(ctx, key, expected, owner, Date.now());
    if (!deleted.ok) return refuse(deleted);
    closePages(ctx, key);
    if (deleted.hidden) sendWidgets(ctx);
    await ctx.refreshOverlayTokens();
    return done();
  }
  const content = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})\/content$/u);
  if (content && request.method === "PUT") {
    const body = await readBody(request, ["size", "alerts", "widgets", "topfi"], CONTENT_REQUEST_BYTES);
    if (body instanceof Response) return body;
    const saved = await saveContent(ctx, content[1]!, body, actor);
    return saved.ok ? done() : refuse(saved);
  }
  const rotate = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})\/rotate$/u);
  if (rotate && request.method === "POST") {
    const key = rotate[1]!;
    const owner = await confirm(ctx, actor);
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

async function confirm(ctx: OverlayRouteContext, actor: ChangeActor): Promise<ChangeActor | Response> {
  try { return await ctx.confirmOwner(actor); } catch (error) {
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

function refuse({ error, status, fields, kind, id, revision, record_id }: StoreFailure): Response {
  return apiError(error, status, { fields, kind, id, revision, record_id });
}
