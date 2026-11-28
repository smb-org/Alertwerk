import { getTopfiOrigin, renderOverlayHtml, renderStageHtml } from "./stage";
import { constantTimeEqual } from "./crypto";
export { ChannelObject } from "./channel";

export type WorkerEnvironment = Env;

export async function handleRequest(
  request: Request,
  env: WorkerEnvironment,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/health" && request.method === "GET") {
    return Response.json({ ok: true, version: "0.1.0" }, { headers: noStoreHeaders() });
  }

  const stageMatch = url.pathname.match(/^\/stage\/([^/]+)$/u);
  if (stageMatch && request.method === "GET") {
    if (!await tokenMatches(env.STAGE_TOKEN, stageMatch[1]!)) return new Response(null, { status: 404 });
    const topfiOrigin = getTopfiOrigin(env.TOPFI_BASE_URL);
    const rendered = renderStageHtml(topfiOrigin, env.TOPFI_WIDGET_KEY, env.STAGE_TOKEN!,
      url.searchParams.get("debug") === "1", url.origin);
    return new Response(rendered.body, {
      status: 200,
      headers: {
        ...noStoreHeaders(),
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": rendered.contentSecurityPolicy,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  const overlayMatch = url.pathname.match(/^\/o\/([^/]+)$/u);
  if (overlayMatch && request.method === "GET") {
    if (!await tokenMatches(env.OVERLAY_TOKEN, overlayMatch[1]!)) return new Response(null, { status: 404 });
    const rendered = renderOverlayHtml(env.OVERLAY_TOKEN!, url.origin);
    return new Response(rendered.body, {
      status: 200,
      headers: {
        ...noStoreHeaders(),
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": rendered.contentSecurityPolicy,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  if (url.pathname === "/admin/topfi/status" && request.method === "GET") {
    if (!await bearerMatches(request.headers.get("authorization"), env.ADMIN_TOKEN)) {
      return Response.json({ error: "unauthorized" }, { status: 401, headers: noStoreHeaders() });
    }
    return fetchTopfiStatus(env, fetcher);
  }

  if (url.pathname === "/ws" && request.method === "GET") {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const role = url.searchParams.get("r");
    const protocols = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim()) ?? [];
    if (!protocols.includes("alertwerk.v1")) return new Response(null, { status: 404 });
    const requestedToken = getProtocolToken(protocols.join(","));
    const expectedToken = tokenForRole(env, role);
    if (!expectedToken || !requestedToken || !await tokenMatches(expectedToken, requestedToken)) {
      return new Response(null, { status: 404 });
    }
    const name = broadcasterName(env);
    if (!name) {
      return Response.json({ error: "broadcaster_not_configured" }, { status: 503, headers: noStoreHeaders() });
    }
    const stub = env.CHANNEL.getByName(name);
    return stub.fetch(request);
  }

  return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

const worker = {
  fetch(request: Request, env: WorkerEnvironment): Promise<Response> {
    return handleRequest(request, env);
  }
};

export default worker;

async function fetchTopfiStatus(env: WorkerEnvironment, fetcher: typeof fetch): Promise<Response> {
  const origin = getTopfiOrigin(env.TOPFI_BASE_URL);
  if (!origin || !env.TOPFI_API_KEY) {
    return Response.json({ error: "topfi_not_configured" }, { status: 503, headers: noStoreHeaders() });
  }
  const startedAt = performance.now();
  try {
    const response = await fetcher(`${origin}/api/v1/status`, {
      method: "GET",
      headers: { "X-API-Key": env.TOPFI_API_KEY },
      redirect: "manual",
      signal: AbortSignal.timeout(3_000)
    });
    if (response.status !== 200 || response.type === "opaqueredirect") {
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      return invalidTopfiStatus(latencyMs);
    }
    let data: unknown;
    try {
      data = await response.json() as unknown;
    } catch {
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      return invalidTopfiStatus(latencyMs);
    }
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    if (!isTopfiStatusPayload(data)) return invalidTopfiStatus(latencyMs);
    const body = { ...data, latency_ms: latencyMs };
    return Response.json(body, { headers: noStoreHeaders() });
  } catch {
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    return Response.json({ error: "topfi_status_failed", latency_ms: latencyMs }, { status: 502, headers: noStoreHeaders() });
  }
}

function tokenForRole(env: WorkerEnvironment, role: string | null): string | undefined {
  if (role === "overlay") return env.OVERLAY_TOKEN;
  if (role === "goal") return env.GOAL_TOKEN;
  if (role === "stage") return env.STAGE_TOKEN;
  return undefined;
}

function broadcasterName(env: WorkerEnvironment): string | null {
  const id = env.BROADCASTER_ID?.trim();
  if (id) return id;
  return env.TEST_MODE === "1" || env.ENVIRONMENT === "development" || env.ENVIRONMENT === "test"
    ? "local-channel"
    : null;
}

function invalidTopfiStatus(latencyMs: number): Response {
  return Response.json({
    error: "invalid_status_payload",
    reason: "invalid_status_payload",
    latency_ms: latencyMs
  }, { status: 502, headers: noStoreHeaders() });
}

function isTopfiStatusPayload(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.ready === "boolean" && Object.hasOwn(value, "reason") &&
    (value.reason === null || typeof value.reason === "string") && typeof value.busy === "boolean" &&
    isRecord(value.budget) && typeof value.budget.available === "boolean";
}

function getProtocolToken(protocols: string | null): string | null {
  return protocols?.split(",").map((value) => value.trim()).find((value) => value.startsWith("tok."))?.slice(4) ?? null;
}

async function bearerMatches(header: string | null, expected: string | undefined): Promise<boolean> {
  if (!expected || !header) return false;
  const match = header.match(/^Bearer (.+)$/u);
  return match ? tokenMatches(expected, match[1]!) : false;
}

async function tokenMatches(expected: string | undefined, supplied: string): Promise<boolean> {
  if (!expected || supplied.length > 1_024) return false;
  return constantTimeEqual(expected, supplied);
}

function noStoreHeaders(): Record<string, string> {
  return { "Cache-Control": "no-store" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
