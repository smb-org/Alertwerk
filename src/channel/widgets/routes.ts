import type { ChangeActor } from "../../shared/changes";
import { followRuleNeeds, ruleNeeds, type RuleNeedsContext } from "../changes/chat-activation";
import { WIDGET_REQUEST_BYTES } from "../constants";
import { apiError, apiJson, apiValidation, noStoreHeaders, readApiJson } from "../helpers";
import { identityConflict } from "../store-failure";
import { widgetChatState } from "./chat-state";
import type { WidgetContext } from "./context";
import { hideWidget, sendWidgets, showWidget } from "./live";
import { createWidget, deleteWidget, listWidgets, readWidgets, updateWidget, type WidgetResult } from "./store";

export interface WidgetRouteContext extends WidgetContext, RuleNeedsContext {
  invalidateRuleCache(): void;
}

/** The routes for widgets, or null for any other path. The caller plans the alarm after a write. */
export async function handleWidgetRoute(ctx: WidgetRouteContext, request: Request, path: string,
  actor: ChangeActor): Promise<Response | null> {
  if (path === "/widgets" && request.method === "GET") return apiJson({ widgets: listWidgets(ctx) });
  if (path === "/widgets" && request.method === "POST") {
    const body = await readBody(request, ["kind", "name", "settings", "address"]);
    if (body instanceof Response) return body;
    const input = { kind: text(body.kind), name: text(body.name), settings: body.settings, address: body.address };
    const made = followingNeeds(ctx, () => createWidget(ctx, input, actor, Date.now()));
    // Only now has the channel asked for the chat.
    if (made.ok) made.widget.chat = widgetChatState(ctx, made.widget.kind);
    return answer(made, 201);
  }
  const widget = path.match(/^\/widgets\/([1-9][0-9]*)$/u);
  if (widget && request.method === "PUT") {
    const body = await readBody(request, ["name", "settings", "address", "expected_revision", "expected_record_id"]);
    if (body instanceof Response) return body;
    const result = updateWidget(ctx, Number(widget[1]), { ...(body.name === undefined ? {} : { name: text(body.name) }),
      settings: body.settings, address: body.address, expected_revision: body.expected_revision,
      expected_record_id: body.expected_record_id }, actor, Date.now());
    if (result.ok && result.widget.live) sendWidgets(ctx);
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
    const expectedRecordId = await readMeantRecordId(request);
    if (expectedRecordId instanceof Response) return expectedRecordId;
    const id = Number(shown[1]);
    const conflict = meantWidget(ctx, id, expectedRecordId);
    if (conflict) return conflict;
    const result = showWidget(ctx, id, Date.now());
    return result.ok ? done() : apiError(result.error, result.status);
  }
  const hidden = path.match(/^\/widgets\/([1-9][0-9]*)\/hide$/u);
  if (hidden && request.method === "POST") {
    const expectedRecordId = await readMeantRecordId(request);
    if (expectedRecordId instanceof Response) return expectedRecordId;
    const id = Number(hidden[1]);
    const conflict = meantWidget(ctx, id, expectedRecordId);
    if (conflict) return conflict;
    hideWidget(ctx, id);
    return done();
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

/** The widget that `show` or `hide` means, null without a body or without it: then whichever has the number. */
async function readMeantRecordId(request: Request): Promise<string | null | Response> {
  const body = await readBody(request, ["expected_record_id"], { allowEmpty: true });
  if (body instanceof Response) return body;
  const expected = body.expected_record_id;
  if (expected !== undefined && (typeof expected !== "string" || expected.length === 0 || expected.length > 64)) {
    return apiValidation([{ field: "expected_record_id", code: "shape" }]);
  }
  return expected ?? null;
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
