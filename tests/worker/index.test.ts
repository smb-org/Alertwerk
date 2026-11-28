import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { handleRequest } from "../../src/index";

function request(path: string, headers?: HeadersInit): Request {
  return new Request(`https://alertwerk.test${path}`, { headers });
}

describe("L0 worker routes", () => {
  it("returns 404 for a wrong stage token and serves the Topfi widget for the right token", async () => {
    const wrong = await handleRequest(request("/stage/wrong"), env);
    expect(wrong.status).toBe(404);

    const response = await handleRequest(request("/stage/test-stage-token"), env);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html).toContain("https://topfi.example/widget#key=test-widget-key");
    expect(html).not.toContain("?key=test-widget-key");
  });

  it("keeps stage framing disabled while leaving the overlay embeddable", async () => {
    const health = await handleRequest(request("/health"), env);
    const overlay = await handleRequest(request("/o/test-overlay-token"), env);
    const stage = await handleRequest(request("/stage/test-stage-token"), env);

    expect(health.status).toBe(200);
    expect(overlay.status).toBe(200);
    expect(overlay.headers.get("content-security-policy")).not.toContain("frame-ancestors");
    expect(stage.status).toBe(200);
    expect(stage.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("requires a broadcaster ID for production routes that use the Durable Object", async () => {
    const productionEnv = { ...env, BROADCASTER_ID: undefined, TEST_MODE: undefined, ENVIRONMENT: undefined };
    const response = await handleRequest(request("/ws?r=overlay", {
      upgrade: "websocket",
      "sec-websocket-protocol": "alertwerk.v1, tok.test-overlay-token"
    }), productionEnv);

    expect(response.status).toBe(503);
  });

  it("keeps the local-channel fallback in test mode", async () => {
    const response = await handleRequest(request("/ws?r=overlay", {
      upgrade: "websocket",
      "sec-websocket-protocol": "alertwerk.v1, tok.test-overlay-token"
    }), env);

    expect(response.status).toBe(101);
  });

  it("requires a bearer token for the Topfi status probe", async () => {
    const response = await handleRequest(request("/admin/topfi/status"), env);
    expect(response.status).toBe(401);
  });

  it("calls the Topfi API status path and returns its validated JSON with latency", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://topfi.example/api/v1/status");
      expect(new Headers(init?.headers).get("X-API-Key")).toBe("test-topfi-api-key");
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Response.json({ ready: true, reason: null, busy: false, budget: { available: true } });
    });
    const response = await handleRequest(request("/admin/topfi/status", {
      authorization: "Bearer test-admin-token"
    }), env, fetcher);

    expect(response.status).toBe(200);
    const body = await response.json() as {
      ready: boolean; reason: string | null; busy: boolean; budget: { available: boolean }; latency_ms: number
    };
    expect(body).toMatchObject({ ready: true, reason: null, busy: false, budget: { available: true } });
    expect(typeof body.latency_ms).toBe("number");
  });

  it("rejects a non-200 Topfi status response", async () => {
    const response = await handleRequest(request("/admin/topfi/status", {
      authorization: "Bearer test-admin-token"
    }), env, async () => Response.json({ ready: true, reason: null, busy: false, budget: { available: true } }, { status: 201 }));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ reason: "invalid_status_payload" });
  });

  it("rejects Topfi status responses missing required contract fields", async () => {
    const response = await handleRequest(request("/admin/topfi/status", {
      authorization: "Bearer test-admin-token"
    }), env, async () => Response.json({ ready: true, busy: false, budget: { available: "yes" } }));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ reason: "invalid_status_payload" });
  });

  it("treats Topfi redirects as errors and keeps redirect following disabled", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/status" } });
    });
    const response = await handleRequest(request("/admin/topfi/status", {
      authorization: "Bearer test-admin-token"
    }), env, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ reason: "invalid_status_payload" });
  });
});
