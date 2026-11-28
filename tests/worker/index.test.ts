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

  it("requires a bearer token for the Topfi status probe", async () => {
    const response = await handleRequest(request("/admin/topfi/status"), env);
    expect(response.status).toBe(401);
  });

  it("calls the pinned Topfi status origin and returns its JSON with latency", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://topfi.example/status");
      expect(new Headers(init?.headers).get("X-API-Key")).toBe("test-topfi-api-key");
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Response.json({ ready: true, busy: false });
    });
    const response = await handleRequest(request("/admin/topfi/status", {
      authorization: "Bearer test-admin-token"
    }), env, fetcher);

    expect(response.status).toBe(200);
    const body = await response.json() as { ready: boolean; busy: boolean; latency_ms: number };
    expect(body).toMatchObject({ ready: true, busy: false });
    expect(typeof body.latency_ms).toBe("number");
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
  });
});
