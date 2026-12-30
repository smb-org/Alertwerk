import type { ChangeActor } from "../../shared/changes";
import { followRuleNeeds, ruleNeeds, type RuleNeedsContext } from "../changes/chat-activation";
import { apiError, apiJson, apiValidation, noStoreHeaders, readApiJson } from "../helpers";
import { overlayExists } from "../overlays/read";
import { identityConflict } from "../store-failure";
import { widgetChatState } from "./chat-state";
import type { WidgetContext } from "./context";
import { hideWidget, sendWidgets, showWidget } from "./live";
import { placedOverlays } from "./scenes";
import { createWidget, deleteWidget, listWidgets, readWidgets, updateWidget, type WidgetResult } from "./store";

export const WIDGET_REQUEST_BYTES = 16 * 1024;

export interface WidgetRouteContext extends WidgetContext, RuleNeedsContext {
  invalidateRuleCache(): void;
}

/** The routes for widgets, or null for any other path. The caller plans the alarm after a write. */
export async function handleWidgetRoute(ctx: WidgetRouteContext, request: Request, path: string,
  actor: ChangeActor): Promise<Response | null> {
  if (path === "/widgets" && request.method === "GET") return apiJson({ widgets: listWidgets(ctx) });
  if (path === "/widgets" && request.method === "POST") {
    const body = await readBody(request, ["kind", "name", "settings"]);
    if (body instanceof Response) return body;
    const input = { kind: text(body.kind), name: text(body.name), settings: body.settings };
    const made = followingNeeds(ctx, () => createWidget(ctx, input, actor, Date.now()));
    // Only now has the channel asked for the chat.
    if (made.ok) made.widget.chat = widgetChatState(ctx, made.widget.kind);
    return answer(made, 201);
  }
  const widget = path.match(/^\/widgets\/([1-9][0-9]*)$/u);
  if (widget && request.method === "PUT") {
    const body = await readBody(request, ["name", "settings", "place", "overlay", "expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const result = updateWidget(ctx, Number(widget[1]), { ...(body.name === undefined ? {} : { name: text(body.name) }),
      settings: body.settings, place: body.place, overlay: body.overlay, expected_revision: body.expected_revision,
      expected_record_id: body.expected_record_id }, actor, Date.now());
    if (result.ok && (result.widget.live || result.hasHidden)) sendWidgets(ctx);
    return answer(result, 200);
  }
  if (widget && request.method === "DELETE") {
    const body = await readBody(request, ["expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const expected = { expected_revision: body.expected_revision, expected_record_id: body.expected_record_id };
    const result = followingNeeds(ctx, () => deleteWidget(ctx, Number(widget[1]), expected, actor, Date.now()));
    // As it was: a widget that was shown is gone from the pages, too.
    if (result.ok && result.widget.live) sendWidgets(ctx);
    return result.ok ? done() : answer(result, 200);
  }
  const shown = path.match(/^\/widgets\/([1-9][0-9]*)\/show$/u);
  if (shown && request.method === "POST") {
    const choice = await readSwitchChoice(request);
    if (choice instanceof Response) return choice;
    const id = Number(shown[1]);
    const conflict = meantWidget(ctx, id, choice.expectedRecordId);
    if (conflict) return conflict;
    const result = showWidget(ctx, id, Date.now(), choice.overlay);
    return result.ok ? done() : apiError(result.error, result.status);
  }
  const hidden = path.match(/^\/widgets\/([1-9][0-9]*)\/hide$/u);
  if (hidden && request.method === "POST") {
    const choice = await readSwitchChoice(request);
    if (choice instanceof Response) return choice;
    const id = Number(hidden[1]);
    const conflict = meantWidget(ctx, id, choice.expectedRecordId);
    if (conflict) return conflict;
    const { overlay } = choice;
    // Only the route refuses this: for everything else hiding is done where there is nothing to hide.
    if (overlay !== null && overlayExists(ctx, overlay) && readWidgets(ctx, id).length > 0 &&
        !placedOverlays(ctx, id).includes(overlay)) return apiError("widget_not_placed", 409);
    const result = hideWidget(ctx, id, overlay);
    return result.ok ? done() : apiError(result.error, result.status);
  }
  return null;
}

/** For a change of which widgets there are: a widget can need the chat, as a rule can. */
function followingNeeds(ctx: WidgetRouteContext, change: () => WidgetResult): WidgetResult {
  const before = ruleNeeds(ctx);
  const result = change();
  if (result.ok) {
    ctx.invalidateRuleCache();
    followRuleNeeds(ctx, before);
  }
  return result;
}

/**
 * What `show` or `hide` names, each null without a body or without it in one: the scene, where none means all of them, and
 * the widget that is meant, where none means whichever has the number.
 */
async function readSwitchChoice(request: Request):
  Promise<{ overlay: string | null; expectedRecordId: string | null } | Response> {
  const body = await readBody(request, ["overlay", "expected_record_id"], { allowEmpty: true });
  if (body instanceof Response) return body;
  const expected = body.expected_record_id;
  if (expected !== undefined && (typeof expected !== "string" || expected.length === 0 || expected.length > 64)) {
    return apiValidation([{ field: "expected_record_id", code: "shape" }]);
  }
  return { overlay: body.overlay === undefined ? null : text(body.overlay), expectedRecordId: expected ?? null };
}

/**
 * Refuses to switch a widget other than the meant one: an import gives the numbers out anew. No `await` may come between
 * this and the switching.
 */
function meantWidget(ctx: WidgetContext, id: number, expectedRecordId: string | null): Response | null {
  const row = expectedRecordId === null ? undefined : readWidgets(ctx, id)[0];
  if (!row) return null;
  // Switching changes no settings, so only the identity counts, not the revision.
  const conflict = identityConflict(row, { expected_revision: row.revision, expected_record_id: expectedRecordId });
  return conflict ? answer(conflict, 200) : null;
}

async function readBody(request: Request, allowed: readonly string[],
  options: { allowEmpty?: boolean } = {}): Promise<Record<string, unknown> | Response> {
  const parsed = await readApiJson(request, WIDGET_REQUEST_BYTES, options);
  if (!parsed.ok) return apiError(parsed.error, parsed.status);
  const unknown = Object.keys(parsed.value).find((key) => !allowed.includes(key));
  return unknown === undefined ? parsed.value : apiValidation([{ field: unknown, code: "unknown_key" }]);
}

/** Anything but a text counts as an empty one, which neither a kind nor a name can be. */
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function done(): Response {
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}

function answer(result: WidgetResult, status: number): Response {
  if (result.ok) return apiJson(result.widget, status);
  const { error, status: failed, fields, revision, record_id } = result;
  return apiError(error, failed, { fields, revision, record_id });
}
