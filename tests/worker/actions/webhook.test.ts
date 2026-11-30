import { describe, expect, it, vi } from "vitest";
import { buildDiscordPayload, renderDiscordWebhookTemplate, sendDiscordWebhook, validateDiscordWebhookUrl } from "../../../src/actions/webhook";

describe("Discord webhook action", () => {
  it("accepts only exact HTTPS Discord webhook targets", () => {
    expect(validateDiscordWebhookUrl("https://discord.com/api/webhooks/123/token_value")).toBe(true);
    expect(validateDiscordWebhookUrl("https://discordapp.com/api/webhooks/123/token_value")).toBe(true);
    for (const value of [
      "http://discord.com/api/webhooks/123/token_value",
      "https://discord.com.evil.test/api/webhooks/123/token_value",
      "https://evil.discord.com/api/webhooks/123/token_value",
      "https://discord.com:444/api/webhooks/123/token_value",
      "https://discord.com./api/webhooks/123/token_value",
      "https://user:pass@discord.com/api/webhooks/123/token_value",
      `https://discord.com${String.fromCharCode(92)}@evil.test/api/webhooks/123/token_value`,
      "https://discord.com/api/webhooks/123/token_value/..",
      "https://discord.com/api/not-webhooks/123/token_value",
      "https://discord.com/api/webhooks/123/token_value?x=y",
      "https://discord.com/api/webhooks/123/token_value#frag",
      "https://127.0.0.1/api/webhooks/123/token_value",
      "https://[::1]/api/webhooks/123/token_value"
    ]) expect(validateDiscordWebhookUrl(value)).toBe(false);
    expect(validateDiscordWebhookUrl("https://DISCORD.COM/api/webhooks/123/token_value")).toBe(true);
    expect(validateDiscordWebhookUrl("https://discord.com:443/api/webhooks/123/token_value")).toBe(true);
  });

  it("disables all Discord mentions and truncates content", () => {
    const payload = buildDiscordPayload("@everyone @here <@&123> {name}");
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.content).toBe("@everyone @here <@&123> {name}");
    expect(buildDiscordPayload("x".repeat(2_100)).content).toHaveLength(1_900);
  });

  it("preserves configured Discord links while filtering viewer supplied placeholders", () => {
    expect(renderDiscordWebhookTemplate("Raid bei {channel}: {message} https://twitch.tv/mychannel", {
      channel: "Fixture Channel", message: "Willkommen"
    }, false, [])).toBe("Raid bei Fixture Channel: Willkommen https://twitch.tv/mychannel");
    expect(renderDiscordWebhookTemplate("{message}", { message: "https://unsafe.example" }, false, [])).toBeNull();
    expect(renderDiscordWebhookTemplate("{name}", { name: "blocked viewer" }, false, ["blocked viewer"])).toBeNull();
    expect(buildDiscordPayload("@everyone").allowed_mentions).toEqual({ parse: [] });
  });

  it("uses manual redirects and does not read a response body", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 204 });
    });
    const result = await sendDiscordWebhook("https://discord.com/api/webhooks/123/token_value", "hello", fetcher);
    expect(result).toEqual({ state: "done", status: 204 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("treats redirects as failures and a timed out send as unknown", async () => {
    await expect(sendDiscordWebhook("https://discord.com/api/webhooks/123/token_value", "hello",
      async () => new Response(null, { status: 302 }))).resolves.toEqual({ state: "failed", status: 302 });
    await expect(sendDiscordWebhook("https://discord.com/api/webhooks/123/token_value", "hello",
      async () => { throw new Error("timeout"); })).resolves.toEqual({ state: "unknown" });
  });
});
