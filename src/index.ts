import {
  clearOAuthStateCookie,
  clearSessionCookie,
  constantTimeEqual,
  createOAuthStateCookie,
  createSessionCookie,
  OAUTH_STATE_TTL_SECONDS,
  readOAuthStateCookie,
  readSessionCookie,
  linkSocketRole,
  signLink,
  signSceneLink,
  verifyLink,
  type LinkRole,
  type SessionClaims,
  type VerifiedLink
} from "./crypto";
import type { OverlayStatus } from "./channel/overlays/status";
import { authErrorPage } from "./auth-error-page";
import type { AllowMissing } from "./channel/config-import";
import { parseCounterChange, type CounterChange, type CounterValueResult } from "./channel/counter-value";
import { renderGoalHtml, renderOverlayHtml, type TopfiOverlayConfig } from "./stage";
import { testFixture } from "./fixtures";
import { serveMedia } from "./media";
import { channelRequest } from "./channel-request";
import { handleChangesApi } from "./changes-api";
import { handleOverlaysApi } from "./overlays-api";
import { handleWidgetsApi } from "./widgets-api";
import { safeAvatarUrl } from "./channel/helpers";
import type { DirectoryChannelRow, DirectoryRole } from "./directory";
import { isConfiguredSuperAdmin } from "./shared/auth";
import { isChatOutput, ruleCanHaveChatOutput } from "./shared/chat-output";
import {
  channelIdForEvent,
  CHAT_SLOT_TYPES,
  EVENTSUB_DEFINITIONS,
  eventSubConditionMatches,
  exchangeAuthorizationCode,
  isValidEventSubSecret,
  OAUTH_REQUIRED_SCOPES,
  oauthAuthorizationUrl,
  reconcileEventSubSubscriptions,
  validateUserToken,
  verifyEventSubMessage,
  type EventSubCreateIntent,
  type SubscriptionState,
  type UserToken
} from "./twitch";
import type { ChangeActor, ChangeActorRole } from "./shared/changes";
import { EVENT_TYPES, type EventType } from "./shared/types";
import { EVENT_VERSIONS, type SuspensionResult } from "./channel";
import type { LastDelegation } from "./channel/last-delegation";
import type { MemberChange } from "./channel/changes/members";
import { IMPORT_MAX_BYTES } from "./channel/config-transfer";

export { ChannelObject } from "./channel";
export { DirectoryObject } from "./directory";

export type WorkerEnvironment = Env;

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
/** The channel that the routes below `/__test/` are about. */
const E2E_CHANNEL_ID = "4567";

export interface HelixUser {
  id: string;
  login: string;
  displayName: string;
  /** Twitch CDN address as Helix delivered it; null if none, undefined if the resolver does not know. */
  profileImageUrl?: string | null;
}

export type HelixLoginResolver = (login: string) => Promise<HelixUser | null>;

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  consumeOAuthState(state: string, expiresAt: number, now?: number): Promise<boolean>;
  authorize(userId: string, epoch: number, channelId: string): Promise<DirectoryRole | null>;
  channelStatus(channelId: string): Promise<DirectoryChannelRow["status"] | null>;
  isOwner(userId: string, epoch: number, channelId: string): Promise<boolean>;
  channelsFor(userId: string, epoch: number): Promise<DirectoryChannelRow[]>;
  sessionIsCurrent(userId: string, epoch: number): Promise<boolean>;
  allChannels(): Promise<DirectoryChannelRow[]>;
  claimProfileImageLookup(now?: number): Promise<string[]>;
  setProfileImages(entries: Array<{ channelId: string; url: string | null }>): Promise<void>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string; profileImageUrl?: string | null
  }): Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "invited" | "active" | "suspended", resuming?: boolean):
    Promise<{ ok: boolean; error?: string }>;
  bumpEpoch(userId: string, expectedEpoch?: number): Promise<number>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  identityTokenForValidation(userId: string): Promise<{ accessToken: string; validatedAt: number; generation: number } | null>;
  markIdentityTokenValidated(userId: string, generation: number, validatedAt?: number): Promise<boolean>;
  invalidateIdentityToken(userId: string, generation: number): Promise<number>;
  bumpEpochOnce(userId: string, operationId: string): Promise<number>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  removeMember(channelId: string, userId: string): Promise<string | null>;
  membersFor(channelId: string): Promise<Array<{ userId: string; login: string; role: "owner" | "manager"; addedAt: number }>>;
  claimChatSlot(channelId: string): Promise<boolean>;
  releaseChatSlot(channelId: string): Promise<boolean>;
  chatSlotEnabled(channelId: string): Promise<boolean>;
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  chatSlotCommitted(channelId: string): Promise<boolean>;
  chatSlotReserved(channelId: string): Promise<boolean>;
  reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
}

interface ChannelRpc {
  trashedMediaKey(mediaId: number): Promise<string | null>;
  fetch(request: Request): Promise<Response>;
  activate(channelId: string): Promise<boolean>;
  prepare(channelId: string): Promise<boolean>;
  checkLink(channelId: string, role: LinkRole, generation: number, mediaKey?: string): Promise<boolean>;
  checkSceneLink(channelId: string, linkId: string, mediaKey?: string): Promise<string | null>;
  mediaIsServable(key: string): Promise<boolean>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  getOverlayLinks(): Promise<Array<{ key: string; linkId: string }>>;
  oauthStatus(): Promise<{ status: "authorized" | "reauthorize" | "not_authorized"; scopes: string[];
    missingScopes: string[] }>;
  rotateLink(role: "overlay" | "goal", actor: ChangeActor): Promise<number | string | null>;
  setSuspended(suspended: boolean, channelId: string, actor: ChangeActor): Promise<SuspensionResult>;
  setTopfiSecret(secret: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor):
    Promise<{ ok: boolean; error?: string }>;
  removeTopfiSecret(actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  overlayConfig(generation: number): Promise<TopfiOverlayConfig | null>;
  sceneOverlayConfig(linkId: string): Promise<TopfiOverlayConfig | null>;
  topfiStatus(): Promise<{ status: number; body: {
    ready?: boolean; reason?: string | null; busy?: boolean; budget?: { available: boolean };
    configured?: boolean; credentials_stored: boolean; enabled?: boolean; checking?: boolean;
    last?: { at: number; ready: boolean; reason: string | null; busy: boolean; budget: { available: boolean } } | null;
    warning?: { at: number; reason: string } | null; last_delegation: LastDelegation | null; error?: string;
    latency_ms?: number
  } }>;
  exportConfig(): Promise<{ status: number; json: string }>;
  tapChatForTest(event: unknown, messageId: string): Promise<void>;
  addOverlayForTest(input: { name: string; w: number; h: number; alertId: number | null; onlyHere: boolean }): Promise<{ key: string; linkId: string }>;
  importConfig(body: unknown, allowMissing: AllowMissing, actor: ChangeActor): Promise<{ status: number; json: string }>;
  requestTopfiCheck(): Promise<{ ok: boolean; requestedAt?: number; error?: string }>;
  queueTopfiTest(runFx: boolean): Promise<{ ok: boolean; eventId?: string; error?: string }>;
  topfiJob(eventId: string): Promise<{ ok: boolean; event?: Record<string, unknown>; error?: string }>;
  actionStatus(): Promise<OverlayStatus & { configured: Record<string, boolean>; unconfigured: string[];
    last_greet: { at: number; kind: string; reason: string | null } | null; greet_failure_reason: string | null;
    live_since: number | null;
    queue_size: number; last_alert: { at: number; type: string } | null }>;
  listWebhookTargets(): Promise<Array<{ target_id: string; name: string; host: string }>>;
  addWebhookTarget(name: string, url: string, actor: ChangeActor): Promise<{ ok: boolean; targetId?: string; error?: string }>;
  deleteWebhookTarget(id: string, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  listCounters(): Promise<Array<{ name: string; label: string; value: number; goal: number | null }>>;
  recordMemberChange(change: MemberChange, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  createCounter(label: string, actor: ChangeActor): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }>;
  patchCounter(name: string, input: { label?: string; goal?: number | null }, actor: ChangeActor,
    generation?: number): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }>;
  updateCounter(name: string, input: { label?: string; goal?: number | null }, actor: ChangeActor,
    generation?: number): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }>;
  deleteCounter(name: string, actor: ChangeActor, generation?: number): Promise<{ ok: boolean; error?: string; rules?: string[] }>;
  counterGeneration(): Promise<number>;
  setCounterValue(name: string, change: CounterChange, actor: ChangeActor, epoch: number | null):
    Promise<CounterValueResult>;
  resetCounter(name: string, actor: ChangeActor, generation?: number): Promise<{ ok: boolean;
    counter?: { name: string; label: string; value: number; goal: number | null }; error?: string }>;
  storeUserToken(channelId: string, token: Omit<UserToken, "generation">, actor: ChangeActor):
    Promise<{ ok: boolean; error?: string }>;
  getAppAccessToken(): Promise<string>;
  invalidateAppAccessToken(accessToken: string): Promise<boolean>;
  getUserByLogin(login: string): Promise<unknown | null>;
  getEventSubState(): Promise<SubscriptionState>;
  eventSubTypes(): Promise<string[]>;
  chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
  getUsersByLogins(logins: string[]): Promise<unknown[]>;
  getUsersByIds(ids: string[]): Promise<unknown[]>;
  getEventSubSyncStatus(): Promise<Record<string, unknown>>;
  setEventSubSyncStatus(status: Record<string, unknown>): Promise<void>;
  scheduleEventSubPartialRetry(): Promise<void>;
  noteSubscriptionCoverageFailures(generation: number, types: string[]): Promise<boolean>;
  setEventSubState(state: SubscriptionState): Promise<void>;
  beginEventSubReconcile(waitForLease?: boolean): Promise<{ generation: number; state: SubscriptionState; leaseId: string } | null>;
  endEventSubReconcile(leaseId: string, completed?: boolean): Promise<void>;
  isEventSubReconcileCurrent(generation: number): Promise<boolean>;
  persistEventSubState(generation: number, state: SubscriptionState): Promise<boolean>;
  resolvePendingChatCreateIntent(generation: number): Promise<boolean>;
  persistPendingChatCreateIntent(generation: number, value: EventSubCreateIntent): Promise<boolean>;
  clearPendingChatCreateIntent(generation: number, expected: EventSubCreateIntent,
    definitiveRejection?: boolean): Promise<boolean>;
  onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<"ignored" | "handled" | "retry">;
  hasEventSub(subscriptionId: string, type: string, version: string, condition: Record<string, unknown>): Promise<boolean>;
}

type AdminAccess = { session: SessionClaims | null } | { unconfigured: true };

export async function activateChannel(
  env: WorkerEnvironment,
  channelId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const store = directory(env);
  let previousStatus: DirectoryChannelRow["status"] | null = null;
  let statusAttempted = false;
  try {
    previousStatus = (await store.allChannels()).find((channel) => channel.channelId === channelId)?.status ?? null;
    statusAttempted = true;
    const status = await store.setStatus(channelId, "active");
    if (!status.ok) return { ok: false, error: status.error ?? "channel_activation_failed" };
    const activated = await env.CHANNEL.getByName(channelId).activate(channelId);
    if (!activated) {
      if (previousStatus !== "active") await store.setStatus(channelId, "invited");
      return { ok: false, error: "channel_suspended" };
    }
    return { ok: true };
  } catch (error) {
    // Local diagnosis only. Log the message, never the error object, env or token data.
    if (env.DEV_MODE === "1" || env.TEST_MODE === "1") {
      console.error(`channel_activation_failed: ${error instanceof Error ? error.message : "unknown_error"}`);
    }
    if (statusAttempted && previousStatus !== "active") {
      try { await store.setStatus(channelId, "invited"); } catch { /* Keep activation failure as the response. */ }
    }
    return { ok: false, error: "channel_activation_failed" };
  }
}

interface ParsedJson {
  ok: true;
  value: unknown;
}

interface JsonError {
  ok: false;
  status: number;
  error: string;
}

export async function handleRequest(
  request: Request,
  env: WorkerEnvironment,
  resolveHelixLogin: HelixLoginResolver = (login) => resolveTwitchLogin(login, env)
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/__test/session" && request.method === "POST") {
    if (env.TEST_MODE !== "1") return errorResponse("test_mode_disabled", 404);
    const testOrigin = publicBaseUrl(env);
    const testHost = testOrigin ? new URL(testOrigin).hostname : "";
    if (!testOrigin) return errorResponse("test_base_invalid", 404);
    if (!LOCAL_HOSTS.includes(testHost)) return errorResponse("test_host_rejected", 404);
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const channelId = E2E_CHANNEL_ID;
    const login = "e2e_channel";
    const store = directory(env);
    const current = (await store.allChannels()).find((channel) => channel.channelId === channelId);
    const user = await store.touchUser(channelId, login);
    if (!await store.storeIdentityToken(channelId, "e2e-session-fixture", Date.now())) {
      return errorResponse("test_identity_setup_failed", 503);
    }
    if (!current) {
      const created = await store.addChannel({ broadcasterId: channelId, login, displayName: "E2E Channel", createdBy: channelId });
      if (!created.ok) return errorResponse(created.error ?? "test_channel_create_failed", 500);
      const activated = await activateChannel(env, channelId);
      if (!activated.ok) return errorResponse(activated.error, 500);
    } else if (current.status === "invited") {
      const activated = await activateChannel(env, channelId);
      if (!activated.ok) return errorResponse(activated.error, 500);
    }
    // A manager to remove, without asking Twitch for the login.
    if (url.searchParams.has("manager")) await store.addMember(channelId, "4568", "e2e_manager", "manager", channelId);
    const now = Math.floor(Date.now() / 1_000);
    const cookie = await createSessionCookie(env.SESSION_KEY, {
      uid: channelId, login, epoch: user.epoch, exp: now + 24 * 60 * 60
    }, now);
    return Response.json({ settings: `/settings/${channelId}` }, {
      headers: { ...noStoreHeaders(), "Set-Cookie": cookie }
    });
  }
  if (url.pathname === "/__test/chat" && request.method === "POST" && isLocalTestMode(env)) return tapTestChat(request, env);
  if (url.pathname === "/__test/overlay" && request.method === "POST" && isLocalTestMode(env)) return addTestOverlay(request, env);
  const isSettingsShell = url.pathname === "/channels" || /^\/settings\/[0-9]{1,25}$/u.test(url.pathname);
  if (isSettingsShell && request.method === "GET") return serveShell(request, env);
  if (url.pathname === "/" && request.method === "GET") {
    return Response.redirect(new URL("/channels", url).href, 302);
  }
  if (url.pathname === "/health" && request.method === "GET") {
    return Response.json({ ok: true, version: "0.1.0" }, { headers: noStoreHeaders() });
  }

  if (url.pathname === "/eventsub") {
    return handleEventSub(request, env);
  }
  if (url.pathname === "/auth/login" && request.method === "GET") {
    return startOAuth(env, "login");
  }
  if (url.pathname === "/auth/callback" && request.method === "GET") {
    return finishOAuth(request, env);
  }
  if (url.pathname === "/auth/authorize" && request.method === "GET") {
    if (!isStrongSecret(env.SESSION_KEY)) return authErrorPage("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return authErrorPage("unauthorized", 401);
    const channelId = url.searchParams.get("c") ?? "";
    if (session.uid !== channelId || !await directory(env).isOwner(session.uid, session.epoch, channelId)) {
      return authErrorPage("forbidden", 403);
    }
    return startOAuth(env, "authorize", channelId, session);
  }
  if (url.pathname === "/auth/logout" && request.method === "POST") {
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    if (!isStrongSecret(env.SESSION_KEY)) {
      return new Response(null, { status: 503, headers: { ...noStoreHeaders(), "Set-Cookie": clearSessionCookie() } });
    }
    const session = await readSessionCookie(request.headers.get("cookie"), env.SESSION_KEY);
    if (session) await directory(env).bumpEpoch(session.uid, session.epoch);
    return new Response(null, { status: 204, headers: { ...noStoreHeaders(), "Set-Cookie": clearSessionCookie() } });
  }
  if (url.pathname === "/auth/me" && request.method === "GET") {
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return errorResponse("unauthorized", 401);
    const channels = await directory(env).channelsFor(session.uid, session.epoch);
    const channelStatuses = await Promise.all(channels.map(async (channel) => ({
      ...channel,
      oauth: await env.CHANNEL.getByName(channel.channelId).oauthStatus()
    })));
    return Response.json({
      user_id: session.uid,
      login: session.login,
      channels: channelStatuses
    }, { headers: noStoreHeaders() });
  }

  if (url.pathname === "/api/channels" && request.method === "GET") {
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return errorResponse("unauthorized", 401);
    return Response.json({
      user_id: session.uid,
      // Display hint only; /admin/channels re-checks the session on every call.
      super_admin: isConfiguredSuperAdmin(session.uid, env.SUPER_ADMIN_IDS),
      channels: await withProfileImages(env, await directory(env).channelsFor(session.uid, session.epoch))
    }, {
      headers: noStoreHeaders()
    });
  }

  if (url.pathname === "/admin/channels") {
    const admin = await adminRequest(request, env);
    if (!admin) return errorResponse("unauthorized", 401);
    if ("unconfigured" in admin) return errorResponse("admin_auth_unavailable", 503);
    if (request.method === "GET") {
      const channels = admin.session
        ? await directory(env).channelsFor(admin.session.uid, admin.session.epoch)
        : await directory(env).allChannels();
      return Response.json({ channels }, { headers: noStoreHeaders() });
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: noStoreHeaders() });
    if (!validOrigin(request, env) || !isJsonContent(request)) {
      return errorResponse("invalid_request", 403);
    }
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.login !== "string" || !isLogin(parsed.value.login)) {
      return errorResponse("invalid_login", 400);
    }
    let resolved: HelixUser | null;
    try {
      resolved = await resolveHelixLogin(parsed.value.login);
    } catch {
      return errorResponse("helix_unavailable", 502);
    }
    if (!resolved) return errorResponse("channel_not_found", 404);
    if (!isHelixUser(resolved) || resolved.login.toLowerCase() !== parsed.value.login.toLowerCase()) {
      return errorResponse("invalid_helix_response", 502);
    }
    const created = await directory(env).addChannel({
      broadcasterId: resolved.id,
      login: resolved.login.toLowerCase(),
      displayName: resolved.displayName,
      createdBy: admin.session?.uid ?? "admin-token",
      profileImageUrl: resolved.profileImageUrl
    });
    if (!created.ok) return errorResponse(created.error ?? "channel_create_failed", created.error === "channel_exists" ? 409 : 400);
    return Response.json({
      channel_id: resolved.id,
      login: resolved.login.toLowerCase(),
      display_name: resolved.displayName,
      status: "invited",
      settings_url: `/settings/${resolved.id}`
    }, { status: 201, headers: noStoreHeaders() });
  }

  const suspendMatch = url.pathname.match(/^\/admin\/channels\/([0-9]{1,25})\/suspend$/u);
  if (suspendMatch && request.method === "POST") {
    const admin = await adminRequest(request, env);
    if (!admin) return errorResponse("unauthorized", 401);
    if ("unconfigured" in admin) return errorResponse("admin_auth_unavailable", 503);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 1_024);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value)) return errorResponse("invalid_suspension_body", 400);
    if (parsed.value.suspended !== undefined && typeof parsed.value.suspended !== "boolean") {
      return errorResponse("invalid_suspended_state", 400);
    }
    const channelId = suspendMatch[1]!;
    let channels: DirectoryChannelRow[];
    try { channels = await directory(env).allChannels(); } catch { return errorResponse("directory_unavailable", 503); }
    if (!channels.some((channel) => channel.channelId === channelId)) return errorResponse("channel_not_found", 404);
    let result: SuspensionResult;
    try {
      result = await env.CHANNEL.getByName(channelId).setSuspended(parsed.value.suspended !== false, channelId,
        adminActor(admin.session));
    } catch {
      return errorResponse("channel_unavailable", 503);
    }
    return result.ok ? Response.json({ channel_id: channelId, status: result.status }, { headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error, result.error === "active_channel_limit" ? 409 : 503);
  }

  const adminTopfiMatch = url.pathname.match(/^\/admin\/c\/([0-9]{1,25})\/topfi\/status$/u);
  if (adminTopfiMatch && request.method === "GET") {
    const channelId = adminTopfiMatch[1]!;
    const admin = await adminRequest(request, env);
    if (!admin) return errorResponse("unauthorized", 401);
    if ("unconfigured" in admin) return errorResponse("admin_auth_unavailable", 503);
    if (!(await directory(env).allChannels()).some((channel) => channel.channelId === channelId)) {
      return errorResponse("channel_not_found", 404);
    }
    const result = await env.CHANNEL.getByName(channelId).topfiStatus();
    return Response.json(result.body, { status: result.status, headers: noStoreHeaders() });
  }

  const adminTransferMatch = url.pathname.match(/^\/admin\/c\/([0-9]{1,25})\/(export|import)$/u);
  if (adminTransferMatch && request.method === (adminTransferMatch[2] === "export" ? "GET" : "POST")) {
    const channelId = adminTransferMatch[1]!;
    const admin = await adminRequest(request, env);
    if (!admin) return errorResponse("unauthorized", 401);
    if ("unconfigured" in admin) return errorResponse("admin_auth_unavailable", 503);
    const importing = adminTransferMatch[2] === "import";
    if (importing && (!validOrigin(request, env) || !isJsonContent(request))) return errorResponse("invalid_request", 403);
    if (!(await directory(env).allChannels()).some((channel) => channel.channelId === channelId)) {
      return errorResponse("channel_not_found", 404);
    }
    let payload: unknown = {};
    if (importing) {
      const parsed = await readJson(request, IMPORT_MAX_BYTES);
      if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
      payload = parsed.value;
    }
    const stub = env.CHANNEL.getByName(channelId);
    const result = importing
      ? await stub.importConfig(payload, url.searchParams.get("allow_missing") === "1" && {
        media: url.searchParams.get("missing_media"), webhooks: url.searchParams.get("missing_webhooks") },
      adminActor(admin.session))
      : await stub.exportConfig();
    return new Response(result.json, { status: result.status, headers: {
      ...noStoreHeaders(), "content-type": "application/json", ...(!importing && result.status === 200
        ? { "content-disposition": 'attachment; filename="alertwerk-export.json"' } : {}) } });
  }

  if (url.pathname.startsWith("/stage/")) return new Response(null, { status: 404, headers: noStoreHeaders() });
  const scenePathMatch = url.pathname.match(/^\/s\/([^/]+)$/u);
  if (scenePathMatch && request.method === "GET") {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    const resolved = await resolveLink(env, scenePathMatch[1]!, (role) => role === "s");
    if (resolved?.verified.role !== "s") return new Response(null, { status: 404, headers: noStoreHeaders() });
    const config = await resolved.stub.sceneOverlayConfig(resolved.verified.linkId);
    const rendered = renderOverlayHtml(scenePathMatch[1]!, url.origin, config);
    return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
  }
  const rolePathMatch = url.pathname.match(/^\/(o|goal)\/([^/]+)$/u);
  if (rolePathMatch && request.method === "GET") {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    const expectedRole = rolePathMatch[1] === "o" ? "o" : "g";
    const resolved = await resolveLink(env, rolePathMatch[2]!, (role) => role === expectedRole);
    if (!resolved) return new Response(null, { status: 404, headers: noStoreHeaders() });
    if (resolved.verified.role === "o") {
      const config = await resolved.stub.overlayConfig(resolved.verified.generation);
      const rendered = renderOverlayHtml(rolePathMatch[2]!, url.origin, config);
      return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
    }
    if (resolved.verified.role === "g") {
      const counter = url.searchParams.get("counter") ?? url.searchParams.get("c");
      const rendered = renderGoalHtml(rolePathMatch[2]!, url.origin, counter);
      return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
    }
  }

  if (url.pathname === "/ws" && request.method === "GET") {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const protocol = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim()) ?? [];
    const token = protocol.find((value) => value.startsWith("tok."))?.slice(4);
    const requestedRole = socketRole(url.searchParams.get("r"));
    if (!protocol.includes("alertwerk.v1") || !token || !requestedRole) return new Response(null, { status: 404 });
    // The object checks the link again and takes the scene from it; nothing here tells it one.
    const resolved = await resolveLink(env, token, (role) => linkSocketRole(role) === requestedRole);
    if (!resolved) return new Response(null, { status: 404, headers: noStoreHeaders() });
    return resolved.stub.fetch(channelRequest(url.pathname + url.search, request));
  }

  if (url.pathname.startsWith("/media/")) {
    return handleMediaGate(request, env, url);
  }

  const apiChannelMatch = url.pathname.match(/^\/api\/c\/([0-9]{1,25})(?:\/(.*))?$/u);
  if (apiChannelMatch) {
    return handleChannelApi(request, env, url, apiChannelMatch[1]!, `/${apiChannelMatch[2] ?? ""}`,
      resolveHelixLogin);
  }

  return new Response("Not Found", { status: 404, headers: noStoreHeaders() });
}

const worker = {
  fetch(request: Request, env: WorkerEnvironment): Promise<Response> {
    return handleRequest(request, env);
  }
};

export default worker;

async function startOAuth(env: WorkerEnvironment, purpose: "login" | "authorize",
  channelId?: string, session?: SessionClaims): Promise<Response> {
  if (!isStrongSecret(env.SESSION_KEY)) return authErrorPage("session_signing_unavailable", 503);
  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) return authErrorPage("twitch_auth_unavailable", 503);
  if (purpose === "authorize" && !isValidEventSubSecret(env.EVENTSUB_SECRET)) {
    return authErrorPage("eventsub_unavailable", 503);
  }
  const base = publicBaseUrl(env);
  if (!base) return authErrorPage("public_base_unavailable", 503);
  const now = Math.floor(Date.now() / 1000);
  const state = randomState();
  const stateClaims = {
    state, purpose, issuedAt: now, expiresAt: now + OAUTH_STATE_TTL_SECONDS,
    ...(purpose === "authorize" && channelId && session
      ? { channelId, userId: session.uid, epoch: session.epoch }
      : {})
  } as const;
  const cookie = await createOAuthStateCookie(env.SESSION_KEY, stateClaims);
  const location = oauthAuthorizationUrl({
    clientId: env.TWITCH_CLIENT_ID,
    redirectUri: `${base}/auth/callback`,
    state,
    ...(purpose === "authorize" ? { scopes: OAUTH_REQUIRED_SCOPES, forceVerify: true } : {})
  });
  return new Response(null, { status: 302, headers: { ...noStoreHeaders(), Location: location, "Set-Cookie": cookie } });
}

async function finishOAuth(request: Request, env: WorkerEnvironment): Promise<Response> {
  const clearCookie = clearOAuthStateCookie();
  if (!isStrongSecret(env.SESSION_KEY)) return oauthFailure("session_signing_unavailable", 503, clearCookie);
  const stateCookie = await readOAuthStateCookie(request.headers.get("cookie"), env.SESSION_KEY);
  const url = new URL(request.url);
  const suppliedState = url.searchParams.get("state") ?? "";
  if (!stateCookie || !suppliedState || !await constantTimeEqual(stateCookie.state, suppliedState)) {
    return oauthFailure("invalid_oauth_state", 400, clearCookie);
  }
  const now = Math.floor(Date.now() / 1000);
  if (!await directory(env).consumeOAuthState(stateCookie.state, stateCookie.expiresAt, now)) {
    return oauthFailure("invalid_oauth_state", 400, clearCookie);
  }
  if (url.searchParams.has("error")) return oauthFailure("oauth_denied", 400, clearCookie);
  const code = url.searchParams.get("code") ?? "";
  const base = publicBaseUrl(env);
  if (!code || code.length > 4_096 || !base || !env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
    return oauthFailure("invalid_oauth_callback", 400, clearCookie);
  }
  try {
    const token = await exchangeAuthorizationCode({
      clientId: env.TWITCH_CLIENT_ID,
      clientSecret: env.TWITCH_CLIENT_SECRET,
      code,
      redirectUri: `${base}/auth/callback`
    });
    const identity = await validateUserToken(token.accessToken);
    if (identity.clientId !== env.TWITCH_CLIENT_ID || !isTwitchUserId(identity.userId) ||
        !isLogin(identity.login)) return oauthFailure("invalid_twitch_identity", 403, clearCookie);
    if (stateCookie.purpose === "login") {
      const user = await directory(env).touchUser(identity.userId, identity.login);
      if (!await directory(env).storeIdentityToken(identity.userId, token.accessToken, Date.now())) {
        return oauthFailure("identity_token_storage_failed", 503, clearCookie);
      }
      const issuedAt = Math.floor(Date.now() / 1000);
      const sessionCookie = await createSessionCookie(env.SESSION_KEY, {
        uid: identity.userId, login: identity.login, epoch: user.epoch, exp: issuedAt + 86_400
      }, issuedAt);
      const channels = await directory(env).channelsFor(identity.userId, user.epoch);
      const active = channels.filter((channel) => channel.status === "active");
      const invited = channels.filter((channel) => channel.status === "invited");
      const destination = active.length === 1 && invited.length === 0
        ? `${base}/settings/${encodeURIComponent(active[0]!.channelId)}`
        : `${base}/channels`;
      return oauthRedirect(destination, [clearCookie, sessionCookie]);
    }
    const channelId = stateCookie.channelId;
    if (!channelId || stateCookie.userId !== channelId || identity.userId !== channelId) {
      return oauthFailure("oauth_account_mismatch", 403, clearCookie);
    }
    const current = await currentSession(request, env);
    if (!current || current.uid !== channelId || current.epoch !== stateCookie.epoch ||
        !await directory(env).isOwner(current.uid, current.epoch, channelId)) {
      return oauthFailure("oauth_session_changed", 403, clearCookie);
    }
    const missingScopes = OAUTH_REQUIRED_SCOPES.filter((scope) => !identity.scopes.includes(scope));
    if (missingScopes.length > 0) return oauthFailure("missing_oauth_scopes", 403, clearCookie);
    const channel = env.CHANNEL.getByName(channelId);
    const stored = await channel.storeUserToken(channelId, {
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresAt: Math.min(token.expiresAt, Date.now() + identity.expiresIn * 1000),
      scopes: identity.scopes
    }, userActor(current, "owner"));
    if (!stored.ok) return oauthFailure(stored.error ?? "token_storage_failed",
      rpcErrorStatus(stored.error, 503), clearCookie);
    const activated = await activateChannel(env, channelId);
    if (!activated.ok) return oauthFailure(activated.error, 409, clearCookie);
    const liveWebhook = eventSubWebhookSupported(base);
    if (!liveWebhook) {
      await channel.setEventSubSyncStatus({ status: "skipped_local", updatedAt: Date.now() });
      return oauthRedirect(`${base}/settings/${encodeURIComponent(channelId)}?eventsub=skipped_local`, [clearCookie]);
    }
    try {
      const result = await reconcileChannelSubscriptions({
        channelId, channel, clientId: env.TWITCH_CLIENT_ID, callback: `${base}/eventsub`,
        secret: env.EVENTSUB_SECRET!, directory: directory(env)
      });
      const publicResult = { created: result.created, removed: result.removed,
        subscriptionCount: result.subscriptionCount };
      const failedTypes = [...result.failedTypes, ...(!result.chatSlotSynced ? ["channel.chat.message"] : [])];
      const partial = failedTypes.length > 0;
      await channel.setEventSubSyncStatus({ status: partial ? "partial" : "ok", updatedAt: Date.now(),
        ...publicResult, failedTypes, ...(result.chatSlotMissing ? { chatSlotMissing: true } : {}) });
      return oauthRedirect(`${base}/settings/${encodeURIComponent(channelId)}?eventsub=${partial ? "partial" : "ok"}`, [clearCookie]);
    } catch (error) {
      if (error instanceof Error && error.message === "eventsub_reconcile_superseded") {
        return oauthFailure(error.message, 409, clearCookie);
      }
      await channel.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now() });
      return oauthRedirect(`${base}/settings/${encodeURIComponent(channelId)}?eventsub=reconcile_failed`, [clearCookie]);
    }
  } catch (error) {
    if (error instanceof Error && error.message === "eventsub_reconcile_superseded") {
      return oauthFailure(error.message, 409, clearCookie);
    }
    return oauthFailure("twitch_auth_failed", 502, clearCookie);
  }
}

function oauthRedirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ ...noStoreHeaders(), Location: location });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function oauthFailure(error: string, status: number, clearCookie: string): Response {
  return authErrorPage(error, status, clearCookie);
}

async function reconcileChannelSubscriptions(input: {
  channelId: string;
  channel: ChannelRpc;
  clientId: string;
  callback: string;
  secret: string;
  directory: DirectoryRpc;
}): Promise<{ created: number; removed: number; subscriptionCount: number; failedTypes: string[];
  chatState: { enabled: boolean; revision: number }; chatSlotAvailable: boolean; chatSlotSynced: boolean;
  chatSlotMissing: boolean; generation: number }> {
  const reconciliation = await input.channel.beginEventSubReconcile();
  if (!reconciliation) throw new Error("channel_not_active");
  let completed = false;
  try {
    const desiredTypes = new Set(await input.channel.eventSubTypes());
    const chatState = await input.channel.chatRuleState();
    // Restored rules that only wait for the slot have their own retries; here they just keep one that is there.
    const subscribesToChat = desiredTypes.has("channel.chat.message");
    let chatSlotAvailable = true;
    let chatSlotReserved = false;
    if (subscribesToChat) {
      chatSlotAvailable = await input.directory.chatSlotCommitted(input.channelId);
      if (!chatSlotAvailable && !await input.directory.chatSlotReserved(input.channelId)) {
        chatSlotAvailable = await input.directory.syncChatSlot(input.channelId, true, chatState.revision);
      } else if (!chatSlotAvailable) {
        // A reservation is temporary until the API write commits. Do not authorize a live subscription from it.
        chatSlotReserved = true;
      }
    }
    if (!chatSlotAvailable) for (const type of CHAT_SLOT_TYPES) desiredTypes.delete(type);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const appToken = await input.channel.getAppAccessToken();
      try {
        if (!await input.channel.resolvePendingChatCreateIntent(reconciliation.generation)) {
          throw new Error("eventsub_reconcile_superseded");
        }
        const result = await reconcileEventSubSubscriptions({
          channelId: input.channelId,
          appToken,
          clientId: input.clientId,
          callback: input.callback,
          secret: input.secret,
          state: await input.channel.getEventSubState(),
          definitions: EVENTSUB_DEFINITIONS.filter((definition) => desiredTypes.has(definition.type)),
          isCurrent: () => input.channel.isEventSubReconcileCurrent(reconciliation.generation),
          persistState: (nextState) => input.channel.persistEventSubState(reconciliation.generation, nextState),
          onCreateIntent: async (intent) => {
            if (intent.type === "channel.chat.message" && !await input.channel.persistPendingChatCreateIntent(
              reconciliation.generation, intent)) throw new Error("eventsub_reconcile_superseded");
          },
          onCreateRejected: async (intent) => {
            if (intent.type === "channel.chat.message" && !await input.channel.clearPendingChatCreateIntent(
              reconciliation.generation, intent, true)) throw new Error("eventsub_reconcile_superseded");
          },
          onCreatePersisted: async (intent) => {
            if (intent.type === "channel.chat.message" && !await input.channel.clearPendingChatCreateIntent(
              reconciliation.generation, intent)) throw new Error("eventsub_reconcile_superseded");
          }
        });
        if (!await input.channel.isEventSubReconcileCurrent(reconciliation.generation)) {
          throw new Error("eventsub_reconcile_superseded");
        }
        if (!await input.channel.persistEventSubState(reconciliation.generation, result.state)) {
          throw new Error("eventsub_reconcile_superseded");
        }
        const failedTypes = [...result.failedTypes, ...(!chatSlotAvailable && subscribesToChat
          ? ["channel.chat.message"] : [])];
        const chatSlotSynced = subscribesToChat && !chatSlotAvailable ? false
          : await syncReconciledChatSlot(input.channelId,
            { chatState, generation: reconciliation.generation }, input.directory, input.channel) ||
            chatState.enabled && !subscribesToChat;
        if (!await input.channel.isEventSubReconcileCurrent(reconciliation.generation)) {
          throw new Error("eventsub_reconcile_superseded");
        }
        if (failedTypes.length > 0 && !await input.channel.noteSubscriptionCoverageFailures(
          reconciliation.generation, failedTypes)) throw new Error("eventsub_reconcile_superseded");
        if (failedTypes.length > 0 || result.pendingTypes.length > 0) {
          await input.channel.scheduleEventSubPartialRetry();
        }
        completed = true;
        return { created: result.created, removed: result.removed, subscriptionCount: result.state.ids.length,
          failedTypes, chatState, chatSlotAvailable, chatSlotSynced, chatSlotMissing: !chatSlotSynced && !chatSlotReserved,
          generation: reconciliation.generation };
      } catch (error) {
        if (attempt !== 0 || !(error instanceof Error) || error.message !== "twitch_app_token_rejected") throw error;
        await input.channel.invalidateAppAccessToken(appToken);
      }
    }
    throw new Error("twitch_app_token_rejected");
  } finally {
    await input.channel.endEventSubReconcile(reconciliation.leaseId, completed);
  }
}

async function syncReconciledChatSlot(channelId: string, result: {
  chatState: { enabled: boolean; revision: number }; generation: number
}, store: DirectoryRpc, channel?: ChannelRpc): Promise<boolean> {
  if (channel && !await channel.isEventSubReconcileCurrent(result.generation)) {
    throw new Error("eventsub_reconcile_superseded");
  }
  const synced = await store.syncChatSlot(channelId, result.chatState.enabled, result.chatState.revision);
  if (channel && !await channel.isEventSubReconcileCurrent(result.generation)) {
    throw new Error("eventsub_reconcile_superseded");
  }
  return synced;
}

function eventSubWebhookSupported(base: string): boolean {
  try {
    const url = new URL(base);
    return url.protocol === "https:" && (url.port === "" || url.port === "443");
  } catch { return false; }
}

function eventSubMessageType(payload: Record<string, unknown>): string | null {
  if (typeof payload.challenge === "string") return "webhook_callback_verification";
  if (isRecord(payload.event)) return "notification";
  if (isRecord(payload.subscription) && typeof payload.subscription.status === "string" &&
      payload.subscription.status !== "enabled" &&
      payload.subscription.status !== "webhook_callback_verification_pending") return "revocation";
  return null;
}

async function handleEventSub(request: Request, env: WorkerEnvironment): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: noStoreHeaders() });
  if (!isValidEventSubSecret(env.EVENTSUB_SECRET)) return errorResponse("eventsub_unavailable", 503);
  const announced = request.headers.get("content-length");
  if (announced && (!/^\d+$/u.test(announced) || Number(announced) > 65_536)) {
    await cancelRequestBody(request);
    return errorResponse("eventsub_body_too_large", 413);
  }
  let rawBody: Uint8Array | null;
  try { rawBody = await readLimitedBody(request, 65_536); } catch {
    return errorResponse("invalid_eventsub_body", 400);
  }
  if (!rawBody) return errorResponse("eventsub_body_too_large", 413);
  const messageId = request.headers.get("Twitch-Eventsub-Message-Id") ?? "";
  const timestamp = request.headers.get("Twitch-Eventsub-Message-Timestamp") ?? "";
  const signature = request.headers.get("Twitch-Eventsub-Message-Signature") ?? "";
  if (!await verifyEventSubMessage(messageId, timestamp, rawBody, signature, env.EVENTSUB_SECRET)) {
    return errorResponse("invalid_eventsub_signature", 403);
  }
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)) as unknown; } catch {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  if (!isRecord(payload) || !isRecord(payload.subscription)) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  const subscription = payload.subscription;
  const type = typeof subscription.type === "string" ? subscription.type : "";
  const version = typeof subscription.version === "string" ? subscription.version : "";
  const messageType = eventSubMessageType(payload);
  if (!messageType ||
      (request.headers.has("Twitch-Eventsub-Subscription-Type") &&
        request.headers.get("Twitch-Eventsub-Subscription-Type") !== type) ||
      (request.headers.has("Twitch-Eventsub-Subscription-Version") &&
        request.headers.get("Twitch-Eventsub-Subscription-Version") !== version) ||
      (request.headers.has("Twitch-Eventsub-Message-Type") &&
        request.headers.get("Twitch-Eventsub-Message-Type") !== messageType)) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  const callback = `${publicBaseUrl(env) ?? ""}/eventsub`;
  if (!callbackIsExpected(subscription, type, version, callback)) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  if (messageType === "webhook_callback_verification") {
    return typeof payload.challenge === "string" && payload.challenge.length <= 256
      ? new Response(payload.challenge, { status: 200, headers: { ...noStoreHeaders(), "Content-Type": "text/plain; charset=utf-8" } })
      : new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  const condition = subscription.condition as Record<string, unknown>;
  const channelId = channelIdForCondition(type, condition);
  const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === type && item.version === version);
  if (!channelId || !definition || !eventSubConditionMatches(type, channelId, condition)) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  const channel = env.CHANNEL.getByName(channelId);
  const subscriptionId = typeof subscription.id === "string" ? subscription.id : "";
  if (!subscriptionId) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  if (messageType === "revocation") {
    const outcome = await channel.onRevocation(type, version, condition,
      typeof subscription.status === "string" ? subscription.status : "unknown",
      subscriptionId);
    if (outcome === "retry") return errorResponse("revocation_retry", 503);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  if (messageType !== "notification" || !isRecord(payload.event)) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  if (channelIdForEvent(type, payload.event) !== channelId) {
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }
  await channel.ingest(type, version, messageId, Date.parse(timestamp), payload.event, {
    eventSub: { subscriptionId, condition }
  });
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}

function callbackIsExpected(subscription: Record<string, unknown>, type: string, version: string,
  callback: string): boolean {
  const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === type && item.version === version);
  const condition = isRecord(subscription.condition) ? subscription.condition : null;
  const channelId = condition ? channelIdForCondition(type, condition) : null;
  return Boolean(definition && condition && channelId && eventSubConditionMatches(type, channelId, condition)) &&
    subscription.type === type && subscription.version === version && isRecord(subscription.condition) &&
    isRecord(subscription.transport) && subscription.transport.method === "webhook" &&
    subscription.transport.callback === callback && type.length > 0 && version.length > 0;
}

function channelIdForCondition(type: string, condition: Record<string, unknown>): string | null {
  const key = type === "channel.raid" ? "to_broadcaster_user_id" : "broadcaster_user_id";
  const value = condition[key];
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value) ? value : null;
}

function makeTestFixture(type: EventType, channelId: string, overrides?: Record<string, unknown>): Record<string, unknown> {
  const userId = `test-${randomState()}`;
  const event = testFixture(type, overrides, { broadcasterId: channelId, actorId: userId });
  if ("broadcaster_user_id" in event) event.broadcaster_user_id = channelId;
  if (type === "channel.raid") {
    event.to_broadcaster_user_id = channelId;
    event.from_broadcaster_user_id = userId;
  } else if (type === "channel.shoutout.create") event.to_broadcaster_user_id = userId;
  else if (type === "channel.shoutout.receive") event.from_broadcaster_user_id = userId;
  else if (type === "channel.chat.message") event.chatter_user_id = userId;
  else if (type !== "stream.online" && type !== "stream.offline" && type !== "alertwerk.test" &&
      type !== "alertwerk.follow_wave" && event.is_anonymous !== true) event.user_id = userId;
  return event;
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function isTwitchUserId(value: string): boolean {
  return /^[0-9]{1,25}$/u.test(value);
}

async function handleChannelApi(request: Request, env: WorkerEnvironment, url: URL, channelId: string,
  channelPath: string, resolveHelixLogin: HelixLoginResolver): Promise<Response> {
  if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
  const session = await currentSession(request, env);
  if (!session) return errorResponse("unauthorized", 401);
  const role = await directory(env).authorize(session.uid, session.epoch, channelId);
  if (!role) return new Response(null, { status: 404, headers: noStoreHeaders() });
  // Invited channels can be prepared (rules, media, lists ...) before the owner authorizes them.
  const channelStatus = await directory(env).channelStatus(channelId);
  const actor = userActor(session, role);
  if (channelStatus === "invited") await env.CHANNEL.getByName(channelId).prepare(channelId);

  // A new medium, or a new file for one whose file is gone.
  const mediaFile = channelPath.match(/^\/media\/[1-9][0-9]*\/file$/u);
  if ((channelPath === "/media" || mediaFile) && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env)) return errorResponse("invalid_request", 403);
    const channel = env.CHANNEL.getByName(channelId);
    // Both ask the directory again after the body; the epoch is for that.
    return channel.fetch(channelRequest(channelPath, request, { actor, sessionEpoch: session.epoch }));
  }

  if (channelPath === "/status" && request.method === "GET") {
    return Response.json(await env.CHANNEL.getByName(channelId).actionStatus(), { headers: noStoreHeaders() });
  }

  if (channelPath === "/webhook-targets" && request.method === "GET") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    return Response.json({ targets: await env.CHANNEL.getByName(channelId).listWebhookTargets() }, {
      headers: noStoreHeaders()
    });
  }

  if (channelPath === "/webhook-targets" && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 4_096);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.name !== "string" || typeof parsed.value.url !== "string") {
      return errorResponse("invalid_webhook_target", 400);
    }
    const result = await env.CHANNEL.getByName(channelId).addWebhookTarget(parsed.value.name, parsed.value.url, actor);
    return result.ok ? Response.json({ target_id: result.targetId }, { status: 201, headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_webhook_target", 400);
  }

  const webhookTargetMatch = channelPath.match(/^\/webhook-targets\/([A-Za-z0-9_-]{1,64})$/u);
  if (webhookTargetMatch && request.method === "DELETE") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const result = await env.CHANNEL.getByName(channelId).deleteWebhookTarget(webhookTargetMatch[1]!, actor);
    return result.ok ? new Response(null, { status: 204, headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "webhook_target_not_found", result.error === "webhook_target_in_use" ? 409 : 404);
  }

  // Optional on delete, rename and reset. Passed on only when named, so the other callers stay as they were.
  const expected = url.searchParams.get("generation");
  const generation: [number?] = expected === null ? [] : [Number(expected)];
  const counterMatch = channelPath.match(/^\/counters\/([a-z0-9_-]{1,32})$/u);
  if (channelPath === "/counters" && request.method === "GET") {
    const channel = env.CHANNEL.getByName(channelId);
    // Read first: if an import comes in between, a value entered for this answer is refused rather than applied.
    const current = await channel.counterGeneration();
    return Response.json({ generation: current, counters: await channel.listCounters() }, { headers: noStoreHeaders() });
  }
  if (channelPath === "/counters" && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || Object.keys(parsed.value).some((key) => key !== "label") ||
        typeof parsed.value.label !== "string") return errorResponse("invalid_counter", 400);
    const result = await env.CHANNEL.getByName(channelId).createCounter(parsed.value.label, actor);
    return result.ok ? Response.json(result.counter, { status: 201, headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_counter",
        result.error === "counter_limit" || result.error === "counter_label_taken" ? 409 : 400);
  }
  if (counterMatch && (request.method === "PATCH" || request.method === "PUT")) {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || Object.keys(parsed.value).some((key) => !["label", "goal"].includes(key)) ||
        (parsed.value.label !== undefined && typeof parsed.value.label !== "string") ||
        (parsed.value.goal !== undefined && parsed.value.goal !== null && typeof parsed.value.goal !== "number")) {
      return errorResponse("invalid_counter", 400);
    }
    const input: { label?: string; goal?: number | null } = {};
    if (typeof parsed.value.label === "string") input.label = parsed.value.label;
    if (typeof parsed.value.goal === "number" || parsed.value.goal === null) input.goal = parsed.value.goal;
    if (request.method === "PATCH" && Object.keys(parsed.value).length === 0) return errorResponse("invalid_counter", 400);
    const channel = env.CHANNEL.getByName(channelId);
    const result = request.method === "PATCH"
      ? await channel.patchCounter(counterMatch[1]!, input, actor, ...generation)
      : await channel.updateCounter(counterMatch[1]!, input, actor, ...generation);
    return result.ok ? Response.json(result.counter, { headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_counter", result.error === "counter_not_found" ? 404 :
        result.error === "counter_label_taken" || result.error === "counter_replaced" ? 409 : 400);
  }

  if (counterMatch && request.method === "DELETE") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const result = await env.CHANNEL.getByName(channelId).deleteCounter(counterMatch[1]!, actor, ...generation);
    if (result.ok) return new Response(null, { status: 204, headers: noStoreHeaders() });
    if (result.error === "counter_in_use") return Response.json({ error: "counter_in_use", rules: result.rules ?? [] }, {
      status: 409, headers: noStoreHeaders()
    });
    return rpcErrorResponse(result.error ?? "invalid_counter", result.error === "counter_not_found" ? 404 :
      result.error === "delete_locked" ? 503 : result.error === "counter_replaced" ? 409 : 400);
  }
  const counterValueMatch = channelPath.match(/^\/counters\/([a-z0-9_-]{1,32})\/value$/u);
  if (counterValueMatch && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    const change = parseCounterChange(parsed.value);
    if (!change) return errorResponse("invalid_counter", 400);
    const result = await env.CHANNEL.getByName(channelId).setCounterValue(counterValueMatch[1]!, change, actor,
      session.epoch);
    return result.ok ? Response.json(result.counter, { headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_counter", result.error === "counter_not_found" ? 404 :
        result.error === "counter_overflow" || result.error === "counter_replaced" ? 409 :
        result.error === "forbidden" ? 403 : result.error === "authorization_unavailable" ? 503 : 400);
  }
  const counterResetMatch = channelPath.match(/^\/counters\/([a-z0-9_-]{1,32})\/reset$/u);
  if (counterResetMatch && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const result = await env.CHANNEL.getByName(channelId).resetCounter(counterResetMatch[1]!, actor, ...generation);
    return result.ok ? Response.json(result.counter, { headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_counter", result.error === "counter_not_found" ? 404 : result.error === "counter_replaced" ? 409 : 400);
  }

  if (channelPath === "/links" && request.method === "GET") {
    const linkConfig = getLinkConfig(env);
    if (!linkConfig) return errorResponse("link_signing_unavailable", 503);
    const stub = env.CHANNEL.getByName(channelId);
    const generations = await stub.getLinkGenerations();
    const roles: Array<{ key: "overlay" | "goal"; role: "o" | "g"; path: string }> = [
      { key: "overlay", role: "o", path: "o" },
      { key: "goal", role: "g", path: "goal" }
    ];
    const links: Record<string, string> = {};
    for (const link of roles) {
      if (!await stub.checkLink(channelId, link.role, generations[link.key])) continue;
      const token = await signLink(linkConfig.key, channelId, link.role, generations[link.key]);
      links[link.key] = `${linkConfig.base}/${link.path}/${token}`;
    }
    if (Object.keys(links).length !== roles.length) return errorResponse("channel_not_active", 409);
    return Response.json({ links }, { headers: noStoreHeaders() });
  }

  const rotateMatch = channelPath.match(/^\/links\/(overlay|goal)\/rotate$/u);
  if (rotateMatch && request.method === "POST") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const linkConfig = getLinkConfig(env);
    if (!linkConfig) return errorResponse("link_signing_unavailable", 503);
    const linkRole = rotateMatch[1] as "overlay" | "goal";
    const code = linkRole === "overlay" ? "o" : "g";
    if (channelStatus !== "active" && channelStatus !== "invited") return errorResponse("channel_not_active", 409);
    const stub = env.CHANNEL.getByName(channelId);
    const generation = await stub.rotateLink(linkRole, actor);
    if (typeof generation === "string") return rpcErrorResponse(generation, 500);
    if (generation === null) return errorResponse("channel_not_active", 409);
    const token = await signLink(linkConfig.key, channelId, code, generation);
    return Response.json({ role: linkRole, generation, url: `${linkConfig.base}/${linkRole === "overlay" ? "o" : linkRole}/${token}` }, {
      headers: noStoreHeaders()
    });
  }

  if (channelPath === "/members" && request.method === "GET") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    return Response.json({ members: await directory(env).membersFor(channelId) }, { headers: noStoreHeaders() });
  }

  if (channelPath === "/members" && request.method === "POST") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.login !== "string" || !isLogin(parsed.value.login)) {
      return errorResponse("invalid_login", 400);
    }
    if (channelStatus === "suspended") return errorResponse("channel_not_active", 409);
    let resolved: HelixUser | null;
    try {
      resolved = await resolveHelixLogin(parsed.value.login);
    } catch {
      return errorResponse("helix_unavailable", 502);
    }
    if (!resolved) return errorResponse("user_not_found", 404);
    if (!isHelixUser(resolved) || resolved.login.toLowerCase() !== parsed.value.login.toLowerCase()) {
      return errorResponse("invalid_helix_response", 502);
    }
    // Asked again, because the lookup takes a while: what was checked at the start may no longer hold.
    const current = await currentSession(request, env);
    if (!current) return errorResponse("unauthorized", 401);
    const granted = await directory(env).authorize(current.uid, current.epoch, channelId);
    if (!granted) return new Response(null, { status: 404, headers: noStoreHeaders() });
    if (granted !== "owner" && granted !== "admin") return errorResponse("forbidden", 403);
    if (!await directory(env).addMember(channelId, resolved.id, resolved.login.toLowerCase(), "manager", current.uid)) {
      const channel = (await directory(env).allChannels()).find((row) => row.channelId === channelId);
      return channel && channel.status !== "suspended"
        ? errorResponse("member_exists", 409)
        : errorResponse("channel_not_active", 409);
    }
    await recordMemberChange(env, channelId, { action: "create", userId: resolved.id, login: resolved.login.toLowerCase(),
      role: "manager" }, userActor(current, granted));
    return Response.json({ user_id: resolved.id, login: resolved.login.toLowerCase(), role: "manager" }, {
      status: 201, headers: noStoreHeaders()
    });
  }

  const removeMemberMatch = channelPath.match(/^\/members\/([0-9]{1,25})$/u);
  if (removeMemberMatch && request.method === "DELETE") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const userId = removeMemberMatch[1]!;
    const login = await directory(env).removeMember(channelId, userId);
    if (login === null) return errorResponse("member_not_found", 404);
    await recordMemberChange(env, channelId, { action: "delete", userId, login, role: "manager" }, actor);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  if (channelPath === "/topfi/secrets" && (request.method === "PUT" || request.method === "DELETE")) {
    if (role !== "owner" && role !== "manager" &&
        !(role === "admin" && isConfiguredSuperAdmin(session.uid, env.SUPER_ADMIN_IDS))) {
      return errorResponse("forbidden", 403);
    }
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    if (request.method === "DELETE") {
      const removed = await env.CHANNEL.getByName(channelId).removeTopfiSecret(actor);
      return removed.ok ? new Response(null, { status: 204, headers: noStoreHeaders() }) :
        rpcErrorResponse(removed.error ?? "topfi_secret_unavailable", 503);
    }
    const parsed = await readJson(request, 4_096);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.overlay_url !== "string" ||
        typeof parsed.value.api_url !== "string" || typeof parsed.value.api_key !== "string") {
      return errorResponse("invalid_topfi_secret", 400);
    }
    const result = await env.CHANNEL.getByName(channelId).setTopfiSecret({
      overlay_url: parsed.value.overlay_url, api_url: parsed.value.api_url, api_key: parsed.value.api_key
    }, actor);
    return result.ok ? Response.json({ ok: true }, { headers: noStoreHeaders() }) :
      rpcErrorResponse(result.error ?? "invalid_topfi_secret", 400);
  }

  if (channelPath === "/topfi/check" && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 1_024);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || Object.keys(parsed.value).length > 0) return errorResponse("invalid_topfi_check", 400);
    const result = await env.CHANNEL.getByName(channelId).requestTopfiCheck();
    if (!result.ok) return errorResponse(result.error ?? "topfi_check_unavailable",
      result.error === "rate_limited" ? 429 : 409);
    return Response.json({ accepted: true, requested_at: result.requestedAt }, { status: 202, headers: noStoreHeaders() });
  }

  if (channelPath === "/topfi/test" && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 1_024);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || Object.keys(parsed.value).some((key) => key !== "run_fx") ||
        parsed.value.run_fx !== undefined && typeof parsed.value.run_fx !== "boolean") {
      return errorResponse("invalid_topfi_test", 400);
    }
    const result = await env.CHANNEL.getByName(channelId).queueTopfiTest(parsed.value.run_fx === true);
    if (!result.ok) return errorResponse(result.error ?? "topfi_test_unavailable", 409);
    return Response.json({ accepted: true, event_id: result.eventId }, { status: 202, headers: noStoreHeaders() });
  }

  if (channelPath === "/topfi/status" && request.method === "GET") {
    const result = await env.CHANNEL.getByName(channelId).topfiStatus();
    return Response.json(result.body, { status: result.status, headers: noStoreHeaders() });
  }

  const topfiJobMatch = channelPath.match(/^\/topfi\/jobs\/([^/]{1,128})$/u);
  if (topfiJobMatch && request.method === "GET") {
    let eventId: string;
    try { eventId = decodeURIComponent(topfiJobMatch[1]!); } catch { return errorResponse("event_not_found", 404); }
    const channel = env.CHANNEL.getByName(channelId) as unknown as ChannelRpc;
    const result = await channel.topfiJob(eventId);
    return result.ok ? Response.json(result.event, { headers: noStoreHeaders() }) :
      errorResponse(result.error ?? "event_not_found", 404);
  }

  if (channelPath === "/subscriptions" && request.method === "GET") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    const channel = env.CHANNEL.getByName(channelId);
    return Response.json({ subscriptions: await channel.getEventSubState(), sync: await channel.getEventSubSyncStatus() }, {
      headers: noStoreHeaders()
    });
  }

  if (channelPath === "/subscriptions/reconcile" && request.method === "POST") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const base = publicBaseUrl(env);
    if (!base || !env.TWITCH_CLIENT_ID || !isValidEventSubSecret(env.EVENTSUB_SECRET) ||
        !eventSubWebhookSupported(base)) return errorResponse("eventsub_unavailable", 503);
    const channel = env.CHANNEL.getByName(channelId);
    try {
      const result = await reconcileChannelSubscriptions({
        channelId, channel, clientId: env.TWITCH_CLIENT_ID, callback: `${base}/eventsub`,
        secret: env.EVENTSUB_SECRET, directory: directory(env)
      });
      const publicResult = { created: result.created, removed: result.removed,
        subscriptionCount: result.subscriptionCount };
      const failedTypes = [...result.failedTypes, ...(!result.chatSlotSynced ? ["channel.chat.message"] : [])];
      const partial = failedTypes.length > 0;
      await channel.setEventSubSyncStatus({ status: partial ? "partial" : "ok", updatedAt: Date.now(),
        ...publicResult, failedTypes, ...(result.chatSlotMissing ? { chatSlotMissing: true } : {}) });
      return Response.json({ ok: true, ...publicResult, failedTypes }, { headers: noStoreHeaders() });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "eventsub_reconcile_superseded") {
        await channel.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now() });
      }
      if (error instanceof Error && error.message === "channel_not_active") {
        return errorResponse("channel_not_active", 409);
      }
      if (error instanceof Error && error.message === "eventsub_reconcile_superseded") {
        return errorResponse(error.message, 409);
      }
      return errorResponse("eventsub_reconcile_failed", 502);
    }
  }

  if (channelPath === "/test" && request.method === "POST") {
    if (role !== "owner" && role !== "manager" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 4_096);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) ||
        (parsed.value.type !== undefined && parsed.value.event_type !== undefined) ||
        (parsed.value.fixture !== undefined && parsed.value.fields !== undefined)) {
      return errorResponse("invalid_test_event", 400);
    }
    const requestedType = parsed.value.type ?? parsed.value.event_type;
    if (typeof requestedType !== "string" || !EVENT_TYPES.includes(requestedType as EventType) ||
        (parsed.value.fixture !== undefined && !isRecord(parsed.value.fixture)) ||
        (parsed.value.fields !== undefined && !isRecord(parsed.value.fields)) ||
        (parsed.value.force_choice !== undefined && (!Number.isInteger(parsed.value.force_choice) ||
          (parsed.value.force_choice as number) < 0)) ||
        (parsed.value.force_rule_id !== undefined && (!Number.isSafeInteger(parsed.value.force_rule_id) ||
          (parsed.value.force_rule_id as number) <= 0)) ||
        ((parsed.value.force_rule_record_id !== undefined || parsed.value.force_rule_revision !== undefined) &&
          (parsed.value.force_rule_id === undefined || typeof parsed.value.force_rule_record_id !== "string" ||
            parsed.value.force_rule_record_id.length === 0 || parsed.value.force_rule_record_id.length > 64 ||
            !Number.isSafeInteger(parsed.value.force_rule_revision) || (parsed.value.force_rule_revision as number) < 0)) ||
        (parsed.value.force_person_id !== undefined && (parsed.value.force_rule_id === undefined ||
          typeof parsed.value.force_person_id !== "string" || !isTwitchUserId(parsed.value.force_person_id))) ||
        (parsed.value.force_alert_id !== undefined && (!Number.isSafeInteger(parsed.value.force_alert_id) ||
          (parsed.value.force_alert_id as number) <= 0)) ||
        (parsed.value.force_alert_record_id !== undefined && (parsed.value.force_alert_id === undefined ||
          typeof parsed.value.force_alert_record_id !== "string" || parsed.value.force_alert_record_id.length === 0 ||
          parsed.value.force_alert_record_id.length > 64)) ||
        (parsed.value.force_media_id !== undefined && (!Number.isSafeInteger(parsed.value.force_media_id) ||
          (parsed.value.force_media_id as number) <= 0 || parsed.value.force_alert_id === undefined)) ||
        (parsed.value.force_alert_id !== undefined && (parsed.value.force_rule_id !== undefined ||
          parsed.value.force_choice !== undefined)) ||
        (parsed.value.run_fx !== undefined && typeof parsed.value.run_fx !== "boolean") ||
        Object.keys(parsed.value).some((key) => !["type", "event_type", "fixture", "fields", "force_choice",
          "force_rule_id", "force_rule_record_id", "force_rule_revision", "force_alert_id", "force_alert_record_id", "force_media_id", "force_person_id", "run_fx"].includes(key))) {
      return errorResponse("invalid_test_event", 400);
    }
    const type = requestedType as EventType;
    const event = makeTestFixture(type, channelId,
      (parsed.value.fields ?? parsed.value.fixture) as Record<string, unknown> | undefined);
    const messageId = `test-${randomState()}`;
    const result = await env.CHANNEL.getByName(channelId).ingest(
      type, EVENT_VERSIONS[type], messageId, Date.now(), event, {
        isTest: true,
        ...(typeof parsed.value.force_choice === "number" ? { forceChoice: parsed.value.force_choice } : {}),
        ...(typeof parsed.value.force_rule_id === "number" ? { forceRuleId: parsed.value.force_rule_id } : {}),
        ...(typeof parsed.value.force_rule_record_id === "string" ? { forceRuleRecordId: parsed.value.force_rule_record_id,
          forceRuleRevision: parsed.value.force_rule_revision } : {}),
        ...(typeof parsed.value.force_person_id === "string" ? { forcePersonId: parsed.value.force_person_id } : {}),
        ...(typeof parsed.value.force_alert_id === "number" ? { forceAlertId: parsed.value.force_alert_id } : {}),
        ...(typeof parsed.value.force_alert_record_id === "string" ? { forceAlertRecordId: parsed.value.force_alert_record_id } : {}),
        ...(typeof parsed.value.force_media_id === "number" ? { forceMediaId: parsed.value.force_media_id } : {}),
        ...(typeof parsed.value.run_fx === "boolean" ? { runFx: parsed.value.run_fx } : {}),
        ...(isRecord(parsed.value.fields) ? { fields: parsed.value.fields } : {})
      }
    );
    if (result === "force_choice_range") return Response.json({ error: "validation_failed",
      fields: [{ field: "force_choice", code: "range" }] }, { status: 400, headers: noStoreHeaders() });
    if (result === "force_rule_mismatch") return Response.json({ error: "validation_failed",
      fields: [{ field: "force_rule_id", code: "event_type" }] }, { status: 400, headers: noStoreHeaders() });
    if (result === "force_rule_changed") return errorResponse("revision_conflict", 409);
    if (result === "force_person_mismatch") return Response.json({ error: "validation_failed",
      fields: [{ field: "force_person_id", code: "not_in_table" }] }, { status: 400, headers: noStoreHeaders() });
    if (result === "force_alert_missing") return Response.json({ error: "validation_failed",
      fields: [{ field: "force_alert_id", code: "not_found" }] }, { status: 400, headers: noStoreHeaders() });
    if (result === "force_media_mismatch") return Response.json({ error: "validation_failed",
      fields: [{ field: "force_media_id", code: "not_in_list" }] }, { status: 400, headers: noStoreHeaders() });
    if (result === "alert_not_in_scene") return errorResponse("alert_not_in_scene", 409);
    return result === "invalid_input"
      ? errorResponse("invalid_test_event", 400)
      : result === "suspended"
        ? errorResponse("channel_suspended", 409)
        : Response.json({ accepted: result === "accepted", result, message_id: messageId }, {
          status: result === "accepted" ? 202 : 200, headers: noStoreHeaders()
        });
  }

  if (request.method !== "GET" && (!validOrigin(request, env) || !isJsonContent(request))) {
    return errorResponse("invalid_request", 403);
  }
  const changes = await handleChangesApi(request, env, env.CHANNEL.getByName(channelId), channelId, channelPath,
    { role, actor, epoch: session.epoch });
  if (changes) return changes;
  const widgets = await handleWidgetsApi(request, env, env.CHANNEL.getByName(channelId), channelId, channelPath,
    { role, actor, epoch: session.epoch });
  if (widgets) return widgets;
  const overlays = await handleOverlaysApi(request, env.CHANNEL.getByName(channelId), channelId, channelPath,
    { role, actor, epoch: session.epoch, linkConfig: getLinkConfig(env), channelStatus });
  if (overlays) return overlays;
  const ruleWrite = request.method === "POST" && channelPath === "/rules" ||
    request.method === "PUT" && /^\/rules\/[1-9][0-9]*$/u.test(channelPath) ||
    request.method === "DELETE" && /^\/rules\/[1-9][0-9]*$/u.test(channelPath);
  const channel = env.CHANNEL.getByName(channelId);
  if (ruleWrite && channelPath.startsWith("/rules/") || ruleWrite && channelPath === "/rules") {
    const parsed = await readJson(request, 64 * 1024);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    const body = isRecord(parsed.value) ? parsed.value : {};
    const creatingChatRule = request.method === "POST" && body.event_type === "channel.chat.message";
    const updatingChatRule = request.method === "PUT" && body.event_type === "channel.chat.message";
    const chatRuleMutation = creatingChatRule || updatingChatRule;
    const previousChatRule = updatingChatRule ? await readChatRule(channel, channelPath) : null;
    const isFallback = previousChatRule?.is_fallback === true;
    const intendsChatOutput = chatRuleMutation && body.enabled !== false && ruleCanHaveChatOutput(body, isFallback);
    const store = directory(env);
    if (intendsChatOutput && channelStatus !== "active") return errorResponse("channel_not_active", 409);
    const reservationId = intendsChatOutput ? crypto.randomUUID() : null;
    if (reservationId && !await store.reserveChatSlot(channelId, reservationId)) {
      return Response.json({ error: "validation_failed", fields: [{ field: chatOutputField(body, isFallback), code: "chat_capacity" }] },
        { status: 409, headers: noStoreHeaders() });
    }
    const response = await channel.fetch(channelRequest(`${channelPath}${url.search}`, request, { json: parsed.value, actor }));
    const chatState = await channel.chatRuleState();
    if (reservationId) {
      if (!response.ok || !chatState.enabled) {
        if (chatState.enabled) {
          const synced = await store.syncChatSlot(channelId, true, chatState.revision);
          await store.cancelChatSlotReservation(channelId, reservationId);
          if (!synced) return errorResponse("chat_capacity_reconcile_failed", 503);
        } else {
          await store.cancelChatSlotReservation(channelId, reservationId);
        }
      } else if (!await store.commitChatSlotReservation(channelId, reservationId, chatState.revision)) {
        const rolledBack = await rollbackChatRuleWrite(channel, channelPath, request.method, previousChatRule, response,
          actor);
        if (rolledBack) {
          const afterRollback = await channel.chatRuleState();
          const synced = afterRollback.enabled
            ? await store.syncChatSlot(channelId, true, afterRollback.revision)
            : !await store.chatSlotCommitted(channelId) || await store.syncChatSlot(channelId, false, afterRollback.revision);
          await store.cancelChatSlotReservation(channelId, reservationId);
          if (!synced) return errorResponse("chat_capacity_reconcile_failed", 503);
          return Response.json({ error: "validation_failed", fields: [{ field: chatOutputField(body, isFallback),
            code: "chat_capacity" }] }, { status: 409, headers: noStoreHeaders() });
        }
        return errorResponse("chat_capacity_reconcile_failed", 503);
      }
    }
    return response;
  }
  return channel.fetch(channelRequest(`${channelPath}${url.search}`, request, { actor, sessionEpoch: session.epoch }));
}

function chatOutputField(value: Record<string, unknown>, isFallback: boolean): string {
  if (Array.isArray(value.always_actions)) {
    const index = value.always_actions.findIndex((action) => isChatOutput(action, isFallback));
    if (index >= 0) return `always_actions[${index}]`;
  }
  if (Array.isArray(value.choices)) {
    for (const [choiceIndex, choice] of value.choices.entries()) {
      if (!isRecord(choice) || !Array.isArray(choice.actions)) continue;
      const actionIndex = choice.actions.findIndex((action) => isChatOutput(action, isFallback));
      if (actionIndex >= 0) return `choices[${choiceIndex}].actions[${actionIndex}]`;
    }
  }
  return "event_type";
}

async function readChatRule(channel: ChannelRpc, path: string): Promise<Record<string, unknown> | null> {
  const match = path.match(/^\/rules\/([1-9][0-9]*)$/u);
  if (!match) return null;
  const response = await channel.fetch(channelRequest("/rules?event_type=channel.chat.message", null));
  if (!response.ok) return null;
  const value: unknown = await response.json();
  if (!isRecord(value) || !Array.isArray(value.rules)) return null;
  return value.rules.find((rule) => isRecord(rule) && rule.id === Number(match[1])) ?? null;
}

async function rollbackChatRuleWrite(channel: ChannelRpc, path: string, method: string,
  previousRule: Record<string, unknown> | null, response: Response, actor: ChangeActor): Promise<boolean> {
  try {
    const written: unknown = await response.clone().json();
    if (!isRecord(written) || !Number.isSafeInteger(written.id) || !Number.isSafeInteger(written.revision) ||
        typeof written.record_id !== "string") return false;
    let rollbackPath: string;
    let rollbackMethod: "PUT" | "DELETE";
    let rollbackBody: Record<string, unknown>;
    if (method === "POST") {
      rollbackPath = `/rules/${written.id}`;
      rollbackMethod = "DELETE";
      rollbackBody = { expected_revision: written.revision, expected_record_id: written.record_id };
    } else if (method === "PUT" && previousRule) {
      rollbackPath = path;
      rollbackMethod = "PUT";
      rollbackBody = Object.fromEntries(["event_type", "enabled", "name", "conditions", "text_override",
        "cooldown_s", "cooldown_scope", "priority", "always_actions", "choices", "tts_user_text", "include_gifts"]
        .map((key) => [key, previousRule[key]]));
      rollbackBody.expected_revision = written.revision;
      rollbackBody.expected_record_id = written.record_id;
    } else return false;
    const result = await channel.fetch(channelRequest(rollbackPath, null,
      { method: rollbackMethod, json: rollbackBody, actor, origin: "rollback" }));
    return result.ok;
  } catch {
    return false;
  }
}

async function handleMediaGate(request: Request, env: WorkerEnvironment, url: URL): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: noStoreHeaders() });
  const key = decodePathKey(url.pathname.slice("/media/".length));
  if (!key) return new Response(null, { status: 404, headers: noStoreHeaders() });
  const segments = key.split("/");
  const channelId = segments[0] === "c" || segments[0] === "tts" ? segments[1] : null;
  const token = url.searchParams.get("t");
  if (token) {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    const verified = await verifyLink(env.LINK_KEY, token);
    if (!verified || linkSocketRole(verified.role) !== "overlay" || (channelId !== null && verified.channelId !== channelId) ||
        (segments[0] !== "c" && segments[0] !== "default" &&
          !(segments[0] === "tts" && segments.length >= 3 && channelId !== undefined))) {
      return new Response(null, { status: 404, headers: noStoreHeaders() });
    }
    const stub = env.CHANNEL.getByName(verified.channelId);
    if (!await isOpenLink(stub, verified, key)) {
      return new Response(null, { status: 404, headers: noStoreHeaders() });
    }
    return serveMedia(request, env, key);
  }
  if (!channelId && segments[0] === "default") {
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return new Response(null, { status: 404, headers: noStoreHeaders() });
    return serveMedia(request, env, key);
  }
  if (!channelId) return new Response(null, { status: 404, headers: noStoreHeaders() });
  if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
  const session = await currentSession(request, env);
  // Only own files can be in the trash; TTS clips have no media row.
  if (!session || !await directory(env).authorize(session.uid, session.epoch, channelId) ||
      segments[0] === "c" && !await env.CHANNEL.getByName(channelId).mediaIsServable(key)) {
    return new Response(null, { status: 404, headers: noStoreHeaders() });
  }
  return serveMedia(request, env, key);
}

/** `accepts`: which roles a link may have here. */
async function resolveLink(env: WorkerEnvironment, token: string, accepts: (role: LinkRole) => boolean):
    Promise<{ verified: VerifiedLink; stub: ChannelRpc } | null> {
  if (!isStrongSecret(env.LINK_KEY)) return null;
  const verified = await verifyLink(env.LINK_KEY, token);
  if (!verified || !accepts(verified.role)) return null;
  const stub = env.CHANNEL.getByName(verified.channelId);
  return await isOpenLink(stub, verified) ? { verified, stub } : null;
}

/** Asks the channel whether a link with a valid signature still opens something, with a media key also that file. */
async function isOpenLink(stub: ChannelRpc, link: VerifiedLink, ...mediaKey: [] | [string]): Promise<boolean> {
  return link.role === "s" ? await stub.checkSceneLink(link.channelId, link.linkId, ...mediaKey) !== null
    : stub.checkLink(link.channelId, link.role, link.generation, ...mediaKey);
}

async function currentSession(request: Request, env: WorkerEnvironment): Promise<SessionClaims | null> {
  if (!isStrongSecret(env.SESSION_KEY)) return null;
  const claims = await readSessionCookie(request.headers.get("cookie"), env.SESSION_KEY ?? "");
  const store = directory(env);
  if (!claims || !await store.sessionIsCurrent(claims.uid, claims.epoch)) return null;
  let identity: Awaited<ReturnType<DirectoryRpc["identityTokenForValidation"]>>;
  try { identity = await store.identityTokenForValidation(claims.uid); } catch { return null; }
  if (!identity) {
    await store.bumpEpoch(claims.uid, claims.epoch);
    return null;
  }
  if (Date.now() - identity.validatedAt <= 60 * 60_000) return claims;
  try {
    const validation = await validateUserToken(identity.accessToken);
    if (validation.clientId !== env.TWITCH_CLIENT_ID || validation.userId !== claims.uid) {
      await store.invalidateIdentityToken(claims.uid, identity.generation);
      return null;
    }
    if (!await store.markIdentityTokenValidated(claims.uid, identity.generation, Date.now())) return null;
  } catch (error) {
    if (error instanceof Error && error.message === "twitch_token_revoked") {
      await store.invalidateIdentityToken(claims.uid, identity.generation);
    }
    return null;
  }
  return claims;
}

async function adminRequest(request: Request, env: WorkerEnvironment): Promise<AdminAccess | null> {
  const session = await currentSession(request, env);
  if (session && isConfiguredSuperAdmin(session.uid, env.SUPER_ADMIN_IDS)) return { session };
  if (!isStrongSecret(env.ADMIN_TOKEN)) return { unconfigured: true };
  if (await bearerMatches(request.headers.get("authorization"), env.ADMIN_TOKEN)) return { session: null };
  return null;
}

/** The role has changed already, so a missing entry changes nothing about the answer. Logs no person. */
async function recordMemberChange(env: WorkerEnvironment, channelId: string, change: MemberChange,
  actor: ChangeActor): Promise<void> {
  try {
    if ((await env.CHANNEL.getByName(channelId).recordMemberChange(change, actor)).ok) return;
  } catch { /* Logged below, like a refusal. */ }
  console.error(`member_change_not_recorded: ${change.action}`);
}

/** Whoever a checked session belongs to; `role` comes from the directory, never from the client. */
function userActor(session: SessionClaims, role: ChangeActorRole): ChangeActor {
  return { kind: "user", id: session.uid, login: session.login, role };
}

/** The person behind `adminRequest`: a super admin with a session, or the admin token, which has no account. */
function adminActor(session: SessionClaims | null): ChangeActor {
  return session ? userActor(session, "admin") : { kind: "admin_token", id: null, login: null, role: null };
}

function directory(env: WorkerEnvironment): DirectoryRpc {
  return env.DIRECTORY.getByName("directory");
}

function socketRole(value: string | null): ReturnType<typeof linkSocketRole> | null {
  return value === "overlay" || value === "goal" ? value : null;
}

function isStrongSecret(value: string | undefined): value is string {
  return typeof value === "string" && value.length >= 32;
}

async function bearerMatches(header: string | null, expected: string | undefined): Promise<boolean> {
  if (!isStrongSecret(expected) || !header) return false;
  const match = header.match(/^Bearer (.+)$/u);
  return match ? constantTimeEqual(expected, match[1]!) : false;
}

function validOrigin(request: Request, env: WorkerEnvironment): boolean {
  const configured = publicBaseUrl(env);
  if (configured === null) return false;
  const origin = request.headers.get("origin");
  if (origin === configured) return true;
  if (env.TEST_MODE !== "1" || !configured.startsWith("http://localhost:")) return false;
  try { return origin === new URL(request.url).origin; } catch { return false; }
}

function publicBaseUrl(env: WorkerEnvironment): string | null {
  if (!env.PUBLIC_BASE_URL) return null;
  try {
    const url = new URL(env.PUBLIC_BASE_URL);
    const localHttpAllowed = (env.DEV_MODE === "1" || env.TEST_MODE === "1") &&
      LOCAL_HOSTS.includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && localHttpAllowed)) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || url.origin !== env.PUBLIC_BASE_URL.replace(/\/$/u, "")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isLocalTestMode(env: WorkerEnvironment): boolean {
  const base = publicBaseUrl(env);
  return env.TEST_MODE === "1" && base !== null && LOCAL_HOSTS.includes(new URL(base).hostname);
}

/**
 * Hands chat messages to the widgets of the E2E channel, in this order: without a public address Twitch delivers none. They
 * do not pass the rules. With `seventv`, a list as 7TV gives it, the channel has these emotes before: it fetches none itself.
 */
async function tapTestChat(request: Request, env: WorkerEnvironment): Promise<Response> {
  const parsed = await readJson(request, 1024 * 1024);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const { messages, seventv } = isRecord(parsed.value) ? parsed.value : {};
  if (!Array.isArray(messages) || !messages.every((message) => isRecord(message) && typeof message.message_id === "string")) {
    return errorResponse("invalid_chat_fixture", 400);
  }
  const channel = env.CHANNEL.getByName(E2E_CHANNEL_ID);
  if (seventv !== undefined) await channel.setSevenTvForTest(seventv);
  for (const message of messages as Array<{ message_id: string }>) await channel.tapChatForTest(message, message.message_id);
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}

/** Creates a further scene in the E2E channel and answers with its link: so far no route of the product creates one. */
async function addTestOverlay(request: Request, env: WorkerEnvironment): Promise<Response> {
  const linkConfig = getLinkConfig(env);
  if (!linkConfig) return errorResponse("link_signing_unavailable", 503);
  const parsed = await readJson(request, 1_024);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
  const { name, w = 1920, h = 1080, alert_id: alertId = null, only_here: onlyHere = false } =
    isRecord(parsed.value) ? parsed.value : {};
  const isPositive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
  if (typeof name !== "string" || name.length < 1 || name.length > 40 || !isPositive(w) || !isPositive(h) ||
      alertId !== null && !isPositive(alertId) || typeof onlyHere !== "boolean") return errorResponse("invalid_overlay_fixture", 400);
  const { key, linkId } = await env.CHANNEL.getByName(E2E_CHANNEL_ID).addOverlayForTest({ name, w, h, alertId, onlyHere });
  return Response.json({ key, url: `${linkConfig.base}/s/${await signSceneLink(linkConfig.key, E2E_CHANNEL_ID, linkId)}` },
    { status: 201, headers: noStoreHeaders() });
}

function getLinkConfig(env: WorkerEnvironment): { key: string; base: string } | null {
  const base = publicBaseUrl(env);
  return isStrongSecret(env.LINK_KEY) && base ? { key: env.LINK_KEY, base } : null;
}

function isJsonContent(request: Request): boolean {
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

async function readJson(request: Request, maxBytes: number): Promise<ParsedJson | JsonError> {
  const announced = request.headers.get("content-length");
  if (announced !== null && (!/^\d+$/u.test(announced) || Number(announced) > maxBytes)) {
    await cancelRequestBody(request);
    return { ok: false, status: 413, error: "body_too_large" };
  }
  if (!request.body) return { ok: false, status: 400, error: "invalid_json" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch { /* Preserve the size rejection even if cancellation fails. */ }
        return { ok: false, status: 413, error: "body_too_large" };
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch {
    try { await reader.cancel(); } catch { /* Stream may already be closed. */ }
    return { ok: false, status: 400, error: "invalid_json" };
  } finally {
    reader.releaseLock();
  }
}

async function cancelRequestBody(request: Request): Promise<void> {
  try { await request.body?.cancel(); } catch { /* Body may already be locked or closed. */ }
}

async function readLimitedBody(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLogin(value: string): boolean {
  return /^[a-z0-9_]{1,25}$/iu.test(value);
}

function isHelixUser(value: unknown): value is HelixUser {
  return isRecord(value) && typeof value.id === "string" && /^[0-9]{1,25}$/u.test(value.id) &&
    typeof value.login === "string" && isLogin(value.login) &&
    typeof value.displayName === "string" && value.displayName.length > 0 && value.displayName.length <= 100;
}

function decodePathKey(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded || decoded.split("/").some((segment) => !segment || segment === "." || segment === "..")) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function resolveTwitchLogin(login: string, env: WorkerEnvironment): Promise<HelixUser | null> {
  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) throw new Error("helix_unavailable");
  const user: unknown = await env.CHANNEL.getByName("application").getUserByLogin(login) as unknown;
  if (user === null) return null;
  if (!isRecord(user)) throw new Error("helix_unavailable");
  const id = user.id;
  const resolvedLogin = user.login;
  const displayName = user.display_name;
  if (typeof id !== "string" || typeof resolvedLogin !== "string" || typeof displayName !== "string") {
    throw new Error("helix_unavailable");
  }
  return {
    id, login: resolvedLogin, displayName,
    profileImageUrl: safeAvatarUrl(typeof user.profile_image_url === "string" ? user.profile_image_url : null)
  };
}

const PROFILE_IMAGE_LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Fills missing profile pictures with one batched Helix call and returns the rows read again. Never throws and never
 * waits longer than the timeout: without a picture the dashboard shows the first letter.
 */
async function withProfileImages(env: WorkerEnvironment, channels: DirectoryChannelRow[]): Promise<DirectoryChannelRow[]> {
  // Without Twitch app credentials there is nothing to look up; the dashboard shows the first letter.
  if (!env.TWITCH_CLIENT_ID) return channels;
  const store = directory(env);
  let missing: string[];
  try {
    // The claim also covers channels of other users; the lookup stays one call for up to 100 channels.
    missing = await store.claimProfileImageLookup();
  } catch { return channels; }
  if (missing.length < 1) return channels;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const users = await Promise.race([
      env.CHANNEL.getByName("application").getUsersByIds(missing),
      new Promise<unknown[]>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), PROFILE_IMAGE_LOOKUP_TIMEOUT_MS); })
    ]).finally(() => clearTimeout(timer));
    const urls = new Map<string, string | null>(missing.map((id) => [id, null]));
    for (const user of users) {
      if (isRecord(user) && typeof user.id === "string" && urls.has(user.id)) {
        urls.set(user.id, safeAvatarUrl(typeof user.profile_image_url === "string" ? user.profile_image_url : null));
      }
    }
    await store.setProfileImages([...urls].map(([channelId, url]) => ({ channelId, url })));
    const images = new Map(urls);
    return channels.map((channel) => images.has(channel.channelId)
      ? { ...channel, profileImageUrl: images.get(channel.channelId) ?? null } : channel);
  } catch { return channels; }
}

function htmlResponse(body: string, contentSecurityPolicy: string): Response {
  return new Response(body, {
    headers: {
      ...noStoreHeaders(),
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": contentSecurityPolicy,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

async function serveShell(request: Request, env: WorkerEnvironment): Promise<Response> {
  const asset = await env.ASSETS.fetch(new URL("/", request.url));
  const headers = new Headers(asset.headers);
  headers.set("Content-Type", asset.headers.get("content-type") ?? "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Security-Policy", settingsShellContentSecurityPolicy());
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
}

function settingsShellContentSecurityPolicy(): string {
  const development = import.meta.env.MODE === "development";
  return `default-src 'none'; script-src 'self'${development ? " 'unsafe-inline'" : ""}; ` +
    `style-src 'self'${development ? " 'unsafe-inline'" : ""}; img-src 'self' data: https://static-cdn.jtvnw.net; font-src 'self'; ` +
    `media-src 'self' blob:; connect-src 'self'${development ? " ws:" : ""}; base-uri 'none'; ` +
    "object-src 'none'; form-action 'self'; frame-ancestors 'none'";
}

function errorResponse(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: noStoreHeaders() });
}

/** For a failed RPC method; `status` is for the errors that only this method has. */
function rpcErrorResponse(error: string, status: number): Response {
  return errorResponse(error, rpcErrorStatus(error, status));
}

/** A missing person is a fault of the Worker, and a change without an entry is not made, whatever the method. */
function rpcErrorStatus(error: string | undefined, status: number): number {
  if (error === "actor_missing" || error === "change_log_failed") return 500;
  return error === "change_history_full" ? 409 : status;
}

function noStoreHeaders(): Record<string, string> {
  return { "Cache-Control": "no-store" };
}
