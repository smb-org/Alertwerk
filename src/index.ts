import {
  clearSessionCookie,
  constantTimeEqual,
  readSessionCookie,
  signLink,
  verifyLink,
  type LinkRole,
  type SessionClaims
} from "./crypto";
import { renderGoalHtml, renderOverlayHtml, renderStageHtml } from "./stage";
import type { DirectoryChannelRow, DirectoryRole } from "./directory";
import { isConfiguredSuperAdmin } from "./shared/auth";

export { ChannelObject } from "./channel";
export { DirectoryObject } from "./directory";

export type WorkerEnvironment = Env;

export interface HelixUser {
  id: string;
  login: string;
  displayName: string;
}

export type HelixLoginResolver = (login: string) => Promise<HelixUser | null>;

interface DirectoryRpc {
  authorize(userId: string, epoch: number, channelId: string): Promise<DirectoryRole | null>;
  isOwner(userId: string, epoch: number, channelId: string): Promise<boolean>;
  channelsFor(userId: string, epoch: number): Promise<DirectoryChannelRow[]>;
  sessionIsCurrent(userId: string, epoch: number): Promise<boolean>;
  allChannels(): Promise<DirectoryChannelRow[]>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string
  }): Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "invited" | "active" | "suspended", afterChannelUnsuspended?: boolean):
    Promise<{ ok: boolean; error?: string }>;
  bumpEpoch(userId: string, expectedEpoch?: number): Promise<number>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  removeMember(channelId: string, userId: string): Promise<boolean>;
}

interface ChannelRpc {
  fetch(request: Request): Promise<Response>;
  activate(channelId: string): Promise<boolean>;
  checkLink(channelId: string, role: LinkRole, generation: number): Promise<boolean>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number; stage: number }>;
  rotateLink(role: "overlay" | "goal" | "stage"): Promise<number | null>;
  setSuspended(suspended: boolean): Promise<void>;
  setTopfiSecret(secret: { origin: string; apiKey: string; widgetKey: string }):
    Promise<{ ok: boolean; error?: string }>;
  stageConfig(generation: number): Promise<{
    origin: string; widgetKey: string; embed: { x: number; foot: number; size: number; subtitles: boolean }
  } | null>;
  topfiStatus(): Promise<{ status: number; body: {
    ready?: boolean; reason?: string | null; busy?: boolean; budget?: { available: boolean };
    error?: string; latency_ms?: number
  } }>;
}

type AdminAccess = { session: SessionClaims | null } | { unconfigured: true };

export async function activateChannel(
  env: WorkerEnvironment,
  channelId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const directoryRpc = directory(env);
  const status = await directoryRpc.setStatus(channelId, "active");
  if (!status.ok) return { ok: false, error: status.error ?? "channel_activation_failed" };
  try {
    const activated = await env.CHANNEL.getByName(channelId).activate(channelId);
    if (!activated) return { ok: false, error: "channel_suspended" };
    return { ok: true };
  } catch {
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
  if (url.pathname === "/health" && request.method === "GET") {
    return Response.json({ ok: true, version: "0.1.0" }, { headers: noStoreHeaders() });
  }

  if (url.pathname === "/auth/login" || url.pathname === "/auth/callback") {
    return errorResponse("twitch_auth_unavailable", 501);
  }
  if (url.pathname === "/auth/authorize" && request.method === "GET") {
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return errorResponse("unauthorized", 401);
    const channelId = url.searchParams.get("c") ?? "";
    if (session.uid !== channelId || !await directory(env).isOwner(session.uid, session.epoch, channelId)) {
      return errorResponse("forbidden", 403);
    }
    return errorResponse("twitch_auth_unavailable", 501);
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
    return Response.json({
      user_id: session.uid,
      login: session.login,
      channels: await directory(env).channelsFor(session.uid, session.epoch)
    }, { headers: noStoreHeaders() });
  }

  if (url.pathname === "/api/channels" && request.method === "GET") {
    if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
    const session = await currentSession(request, env);
    if (!session) return errorResponse("unauthorized", 401);
    return Response.json({ channels: await directory(env).channelsFor(session.uid, session.epoch) }, {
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
      return errorResponse("helix_unavailable", 501);
    }
    if (!resolved) return errorResponse("channel_not_found", 404);
    if (!isHelixUser(resolved) || resolved.login.toLowerCase() !== parsed.value.login.toLowerCase()) {
      return errorResponse("invalid_helix_response", 502);
    }
    const created = await directory(env).addChannel({
      broadcasterId: resolved.id,
      login: resolved.login.toLowerCase(),
      displayName: resolved.displayName,
      createdBy: admin.session?.uid ?? "admin-token"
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
    if (parsed.value.suspended !== undefined && parsed.value.suspended !== true) {
      return errorResponse("invalid_suspended_state", 400);
    }
    const channelId = suspendMatch[1]!;
    if (!(await directory(env).allChannels()).some((channel) => channel.channelId === channelId)) {
      return errorResponse("channel_not_found", 404);
    }
    try {
      await env.CHANNEL.getByName(channelId).setSuspended(true);
    } catch {
      return errorResponse("channel_unavailable", 503);
    }
    const result = await directory(env).setStatus(channelId, "suspended");
    return result.ok ? Response.json({ channel_id: channelId, status: "suspended" }, { headers: noStoreHeaders() }) :
      errorResponse(result.error ?? "channel_not_found", 404);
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

  const rolePathMatch = url.pathname.match(/^\/(o|goal|stage)\/([^/]+)$/u);
  if (rolePathMatch && request.method === "GET") {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    const expectedRole = rolePathMatch[1] === "o" ? "o" : rolePathMatch[1] === "goal" ? "g" : "s";
    const resolved = await resolveLink(env, rolePathMatch[2]!, expectedRole);
    if (!resolved) return new Response(null, { status: 404, headers: noStoreHeaders() });
    if (expectedRole === "o") {
      const rendered = renderOverlayHtml(rolePathMatch[2]!, url.origin);
      return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
    }
    if (expectedRole === "g") {
      const counter = url.searchParams.get("counter") ?? url.searchParams.get("c");
      const rendered = renderGoalHtml(rolePathMatch[2]!, url.origin, counter);
      return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
    }
    const config = await resolved.stub.stageConfig(resolved.verified.generation);
    const rendered = renderStageHtml(config?.origin ?? null, config?.widgetKey, rolePathMatch[2]!,
      url.searchParams.get("debug") === "1", url.origin, config?.embed);
    return htmlResponse(rendered.body, rendered.contentSecurityPolicy);
  }

  if (url.pathname === "/ws" && request.method === "GET") {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const protocol = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim()) ?? [];
    const token = protocol.find((value) => value.startsWith("tok."))?.slice(4);
    const requestedRole = socketRole(url.searchParams.get("r"));
    if (!protocol.includes("alertwerk.v1") || !token || !requestedRole) return new Response(null, { status: 404 });
    const resolved = await resolveLink(env, token, requestedRole.code);
    if (!resolved) return new Response(null, { status: 404, headers: noStoreHeaders() });
    if (resolved.verified.role !== requestedRole.code) return new Response(null, { status: 404 });
    return resolved.stub.fetch(request);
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

async function handleChannelApi(request: Request, env: WorkerEnvironment, url: URL, channelId: string,
  channelPath: string, resolveHelixLogin: HelixLoginResolver): Promise<Response> {
  if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
  const session = await currentSession(request, env);
  if (!session) return errorResponse("unauthorized", 401);
  const role = await directory(env).authorize(session.uid, session.epoch, channelId);
  if (!role) return new Response(null, { status: 404, headers: noStoreHeaders() });

  if (channelPath === "/links" && request.method === "GET") {
    const linkConfig = getLinkConfig(env);
    if (!linkConfig) return errorResponse("link_signing_unavailable", 503);
    const stub = env.CHANNEL.getByName(channelId);
    const generations = await stub.getLinkGenerations();
    const roles: Array<{ key: keyof typeof generations; role: LinkRole; path: string }> = [
      { key: "overlay", role: "o", path: "o" },
      { key: "goal", role: "g", path: "goal" },
      { key: "stage", role: "s", path: "stage" }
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

  const rotateMatch = channelPath.match(/^\/links\/(overlay|goal|stage)\/rotate$/u);
  if (rotateMatch && request.method === "POST") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const linkConfig = getLinkConfig(env);
    if (!linkConfig) return errorResponse("link_signing_unavailable", 503);
    const linkRole = rotateMatch[1] as "overlay" | "goal" | "stage";
    const code: LinkRole = linkRole === "overlay" ? "o" : linkRole === "goal" ? "g" : "s";
    const stub = env.CHANNEL.getByName(channelId);
    const generation = await stub.rotateLink(linkRole);
    if (generation === null) return errorResponse("channel_not_active", 409);
    const token = await signLink(linkConfig.key, channelId, code, generation);
    return Response.json({ role: linkRole, generation, url: `${linkConfig.base}/${linkRole === "overlay" ? "o" : linkRole}/${token}` }, {
      headers: noStoreHeaders()
    });
  }

  if (channelPath === "/members" && request.method === "POST") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 2_048);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.login !== "string" || !isLogin(parsed.value.login)) {
      return errorResponse("invalid_login", 400);
    }
    let resolved: HelixUser | null;
    try {
      resolved = await resolveHelixLogin(parsed.value.login);
    } catch {
      return errorResponse("helix_unavailable", 501);
    }
    if (!resolved) return errorResponse("user_not_found", 404);
    if (!isHelixUser(resolved) || resolved.login.toLowerCase() !== parsed.value.login.toLowerCase()) {
      return errorResponse("invalid_helix_response", 502);
    }
    if (!await directory(env).addMember(channelId, resolved.id, resolved.login.toLowerCase(), "manager", session.uid)) {
      const channel = (await directory(env).allChannels()).find((row) => row.channelId === channelId);
      return channel?.status === "active"
        ? errorResponse("member_exists", 409)
        : errorResponse("channel_not_active", 409);
    }
    return Response.json({ user_id: resolved.id, login: resolved.login.toLowerCase(), role: "manager" }, {
      status: 201, headers: noStoreHeaders()
    });
  }

  const removeMemberMatch = channelPath.match(/^\/members\/([0-9]{1,25})$/u);
  if (removeMemberMatch && request.method === "DELETE") {
    if (role !== "owner" && role !== "admin") return errorResponse("forbidden", 403);
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    return await directory(env).removeMember(channelId, removeMemberMatch[1]!)
      ? new Response(null, { status: 204, headers: noStoreHeaders() })
      : errorResponse("member_not_found", 404);
  }

  if (channelPath === "/topfi/secrets" && request.method === "PUT") {
    if (role !== "admin" || !isConfiguredSuperAdmin(session.uid, env.SUPER_ADMIN_IDS)) {
      return errorResponse("forbidden", 403);
    }
    if (!validOrigin(request, env) || !isJsonContent(request)) return errorResponse("invalid_request", 403);
    const parsed = await readJson(request, 4_096);
    if (!parsed.ok) return errorResponse(parsed.error, parsed.status);
    if (!isRecord(parsed.value) || typeof parsed.value.origin !== "string" ||
        typeof parsed.value.apiKey !== "string" || typeof parsed.value.widgetKey !== "string") {
      return errorResponse("invalid_topfi_secret", 400);
    }
    const result = await env.CHANNEL.getByName(channelId).setTopfiSecret({
      origin: parsed.value.origin, apiKey: parsed.value.apiKey, widgetKey: parsed.value.widgetKey
    });
    return result.ok ? Response.json({ ok: true }, { headers: noStoreHeaders() }) :
      errorResponse(result.error ?? "invalid_topfi_secret", 400);
  }

  if (channelPath === "/topfi/status" && request.method === "GET") {
    const result = await env.CHANNEL.getByName(channelId).topfiStatus();
    return Response.json(result.body, { status: result.status, headers: noStoreHeaders() });
  }

  if (request.method !== "GET" && (!validOrigin(request, env) || !isJsonContent(request))) {
    return errorResponse("invalid_request", 403);
  }
  const forwarded = new Request(`https://channel.internal${channelPath}${url.search}`, request);
  return env.CHANNEL.getByName(channelId).fetch(forwarded);
}

async function handleMediaGate(request: Request, env: WorkerEnvironment, url: URL): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: noStoreHeaders() });
  const key = decodePathKey(url.pathname.slice("/media/".length));
  if (!key) return new Response(null, { status: 404, headers: noStoreHeaders() });
  const segments = key.split("/");
  const channelId = segments[0] === "c" ? segments[1] : null;
  const token = url.searchParams.get("t");
  if (token) {
    if (!isStrongSecret(env.LINK_KEY)) return errorResponse("link_signing_unavailable", 503);
    const verified = await verifyLink(env.LINK_KEY ?? "", token, "o");
    if (!verified || (channelId !== null && verified.channelId !== channelId) ||
        (segments[0] !== "c" && segments[0] !== "default")) return new Response(null, { status: 404 });
    const stub = env.CHANNEL.getByName(verified.channelId);
    if (!await stub.checkLink(verified.channelId, verified.role, verified.generation)) {
      return new Response(null, { status: 404 });
    }
    return errorResponse("media_not_implemented", 501);
  }
  if (!channelId) return new Response(null, { status: 404 });
  if (!isStrongSecret(env.SESSION_KEY)) return errorResponse("session_signing_unavailable", 503);
  const session = await currentSession(request, env);
  if (!session || !await directory(env).authorize(session.uid, session.epoch, channelId)) {
    return new Response(null, { status: 404 });
  }
  return errorResponse("media_not_implemented", 501);
}

async function resolveLink(env: WorkerEnvironment, token: string, role: LinkRole): Promise<{
  verified: NonNullable<Awaited<ReturnType<typeof verifyLink>>>;
  stub: ChannelRpc;
} | null> {
  if (!isStrongSecret(env.LINK_KEY)) return null;
  const verified = await verifyLink(env.LINK_KEY ?? "", token, role);
  if (!verified) return null;
  const stub = env.CHANNEL.getByName(verified.channelId);
  if (!await stub.checkLink(verified.channelId, role, verified.generation)) return null;
  return { verified, stub };
}

async function currentSession(request: Request, env: WorkerEnvironment): Promise<SessionClaims | null> {
  if (!isStrongSecret(env.SESSION_KEY)) return null;
  const claims = await readSessionCookie(request.headers.get("cookie"), env.SESSION_KEY ?? "");
  if (!claims || !await directory(env).sessionIsCurrent(claims.uid, claims.epoch)) return null;
  return claims;
}

async function adminRequest(request: Request, env: WorkerEnvironment): Promise<AdminAccess | null> {
  const session = await currentSession(request, env);
  if (session && isConfiguredSuperAdmin(session.uid, env.SUPER_ADMIN_IDS)) return { session };
  if (!isStrongSecret(env.ADMIN_TOKEN)) return { unconfigured: true };
  if (await bearerMatches(request.headers.get("authorization"), env.ADMIN_TOKEN)) return { session: null };
  return null;
}

function directory(env: WorkerEnvironment): DirectoryRpc {
  return env.DIRECTORY.getByName("directory");
}

function socketRole(value: string | null): { name: "overlay" | "goal" | "stage"; code: LinkRole } | null {
  if (value === "overlay") return { name: "overlay", code: "o" };
  if (value === "goal") return { name: "goal", code: "g" };
  if (value === "stage") return { name: "stage", code: "s" };
  return null;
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
  return configured !== null && request.headers.get("origin") === configured;
}

function publicBaseUrl(env: WorkerEnvironment): string | null {
  if (!env.PUBLIC_BASE_URL) return null;
  try {
    const url = new URL(env.PUBLIC_BASE_URL);
    const localHttpAllowed = (env.DEV_MODE === "1" || env.TEST_MODE === "1") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && localHttpAllowed)) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || url.origin !== env.PUBLIC_BASE_URL.replace(/\/$/u, "")) return null;
    return url.origin;
  } catch {
    return null;
  }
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

function isSuccessfulHelixResponse(response: Response): boolean {
  return response.status >= 200 && response.status < 300 && response.type !== "opaqueredirect";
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
  const tokenResponse = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.TWITCH_CLIENT_ID,
      client_secret: env.TWITCH_CLIENT_SECRET,
      grant_type: "client_credentials"
    }),
    signal: AbortSignal.timeout(2_000)
  });
  if (!isSuccessfulHelixResponse(tokenResponse)) throw new Error("helix_unavailable");
  const tokenBody: unknown = await tokenResponse.json();
  if (!isRecord(tokenBody) || typeof tokenBody.access_token !== "string" || !tokenBody.access_token) {
    throw new Error("helix_unavailable");
  }
  const usersResponse = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, {
    redirect: "manual",
    headers: {
      "Client-Id": env.TWITCH_CLIENT_ID,
      Authorization: `Bearer ${tokenBody.access_token}`
    },
    signal: AbortSignal.timeout(2_000)
  });
  if (!isSuccessfulHelixResponse(usersResponse)) throw new Error("helix_unavailable");
  const usersBody: unknown = await usersResponse.json();
  if (!isRecord(usersBody) || !Array.isArray(usersBody.data)) throw new Error("helix_unavailable");
  const user = usersBody.data[0];
  if (user === undefined) return null;
  if (!isRecord(user) || typeof user.id !== "string" || typeof user.login !== "string" ||
      typeof user.display_name !== "string") throw new Error("helix_unavailable");
  return { id: user.id, login: user.login, displayName: user.display_name };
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

function errorResponse(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: noStoreHeaders() });
}

function noStoreHeaders(): Record<string, string> {
  return { "Cache-Control": "no-store" };
}
