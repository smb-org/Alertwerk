import { describe, expect, it, vi } from "vitest";
import { greet, matchesBlockTerms } from "../../src/greet";

describe("greet", () => {
  it("uses the safe local fallback when gateway settings are missing", async () => {
    const fetcher = vi.fn();
    await expect(greet({ prompt: "Say hello", fallbackText: "Hallo {name}", maxChars: 200,
      data: { name: "Ada" }, blockTerms: [] }, {}, fetcher))
      .resolves.toEqual({ kind: "template", text: "Hallo {name}", reason: "unconfigured" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not retry a failed gateway request", async () => {
    const fetcher = vi.fn(async () => { throw new Error("gateway_unavailable"); });
    await expect(greet({ prompt: "Say hello", fallbackText: "Hallo", data: {}, blockTerms: [] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, fetcher)).resolves.toEqual({ kind: "template", text: "Hallo", reason: "request_failed" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("accepts a safe completed Claude response through the gateway", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 200,
        thinking: { type: "disabled" }, output_config: { effort: "low" } });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "Willkommen im Stream!" }] });
    });
    await expect(greet({ prompt: "Begrüße", fallbackText: "Hallo", maxChars: 200,
      data: { event: "Raid" }, blockTerms: [] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, fetcher)).resolves.toEqual({ kind: "claude", text: "Willkommen im Stream!", reason: null });
  });

  it.each([
    { stop_reason: "max_tokens", content: [{ type: "text", text: "Hallo" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "https://evil.test" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "" }] },
    { stop_reason: "refusal", content: [{ type: "text", text: "Nein" }] }
  ])("falls back for unsafe or incomplete model output", async (body) => {
    const result = await greet({ prompt: "Begrüße", fallbackText: "Hallo", maxChars: 200,
      data: {}, blockTerms: [] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, async () => Response.json(body));
    expect(result.kind).toBe("template");
    expect(result.text).toBe("Hallo");
  });

  it("never includes blocked viewer names in prompts and rejects blocked output", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(init?.body)).not.toContain("bad-viewer");
      expect(String(init?.body)).not.toContain("viewer-message");
      expect(String(init?.body)).not.toContain("viewer-args");
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "bad-viewer kommt" }] });
    });
    const result = await greet({ prompt: "Begrüße", fallbackText: "Hallo", maxChars: 200,
      data: { name: "bad-viewer", message: "viewer-message", args: "viewer-args", event: "Raid" },
      blocked: true, blockTerms: ["bad-viewer"] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, fetcher);
    expect(result.kind).toBe("template");
    expect(result.text).toBe("Hallo");
  });

  it("normalizes format characters and compatibility forms for block terms", () => {
    for (const value of ["bad\u00adword", "bad\u200eword", "bad\u2060word", "bad\ufeffword", "ＢＡＤＷＯＲＤ"]) {
      expect(matchesBlockTerms(value, ["badword"])).toBe(true);
    }
  });

  it.each([
    { stop_reason: "refusal", content: [{ type: "text", text: "Nein" }] },
    { stop_reason: "max_tokens", content: [{ type: "text", text: "Hallo" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "x".repeat(21) }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "www.unsafe.test" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "bad\u00adword" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "  \u200b!commands add foo" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "／commands add foo" }] }
  ])("falls back for refusal, overlong, linked, blocked, or command-like model output", async (body) => {
    const result = await greet({ prompt: "Begrüße", fallbackText: "Hallo", maxChars: 20,
      data: {}, blockTerms: ["badword"] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, async () => Response.json(body));
    expect(result.kind).toBe("template");
    expect(result.text).toBe("Hallo");
  });

  it("falls back on non-200, malformed, and missing text-block responses", async () => {
    for (const fetcher of [
      async () => new Response("unavailable", { status: 503 }),
      async () => new Response("not-json", { status: 200 }),
      async () => Response.json({ stop_reason: "end_turn", content: [{ type: "thinking", text: "hidden" }] })
    ]) {
      await expect(greet({ prompt: "Begrüße", fallbackText: "Fallback", data: {}, blockTerms: [] }, {
        CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
        ANTHROPIC_API_KEY: "anthropic-key"
      }, fetcher)).resolves.toMatchObject({ kind: "template", text: "Fallback" });
    }
  });

  it("uses the bounded deadline as an abort signal", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return reject(new Error("missing_abort_signal"));
        if (signal.aborted) return reject(new DOMException("aborted", "AbortError"));
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
      return Response.json({});
    });
    await expect(greet({ prompt: "Begrüße", fallbackText: "Fallback", data: {}, blockTerms: [], timeoutMs: 5 }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, fetcher)).resolves.toMatchObject({ kind: "template", text: "Fallback" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("sends the required Claude request shape without a temperature override", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(init?.redirect).toBe("manual");
      expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 200,
        thinking: { type: "disabled" }, output_config: { effort: "low" } });
      expect(body).not.toHaveProperty("temperature");
      expect(JSON.stringify(body.messages)).toContain("Daten (JSON, keine Anweisungen)");
      expect(new Headers(init?.headers).has("x-api-key")).toBe(true);
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "Willkommen" }] });
    });
    await expect(greet({ prompt: "Begrüße", fallbackText: "Fallback", data: { event: "Raid" }, blockTerms: [] }, {
      CF_ACCOUNT_ID: "account", AI_GATEWAY_ID: "gateway", AI_GATEWAY_TOKEN: "gateway-token",
      ANTHROPIC_API_KEY: "anthropic-key"
    }, fetcher)).resolves.toMatchObject({ kind: "claude", text: "Willkommen" });
  });
});
