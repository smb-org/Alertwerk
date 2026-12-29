import { describe, expect, it, vi } from "vitest";
import { hmacHex } from "../../src/crypto";
import { channelIdForEvent, eventSubConditionMatches, EVENTSUB_DEFINITIONS, verifyEventSubMessage } from "../../src/twitch";
import { handleRequest, type WorkerEnvironment } from "../../src/index";

const secret = "eventsub-test-secret-which-is-long-enough";

async function signedHeaders(body: Uint8Array, now = Date.now()): Promise<Headers> {
  const id = crypto.randomUUID();
  const timestamp = new Date(now).toISOString();
  const prefix = new TextEncoder().encode(id + timestamp);
  const message = new Uint8Array(prefix.length + body.length);
  message.set(prefix);
  message.set(body, prefix.length);
  return new Headers({
    "Twitch-Eventsub-Message-Id": id,
    "Twitch-Eventsub-Message-Timestamp": timestamp,
    "Twitch-Eventsub-Message-Signature": `sha256=${await hmacHex(secret, message)}`
  });
}

describe("EventSub webhook verification", () => {
  it("verifies signatures over the exact raw bytes and rejects stale or altered messages", async () => {
    const raw = new TextEncoder().encode('{"text":"Grüße"}');
    const headers = await signedHeaders(raw);
    const id = headers.get("Twitch-Eventsub-Message-Id")!;
    const timestamp = headers.get("Twitch-Eventsub-Message-Timestamp")!;
    const signature = headers.get("Twitch-Eventsub-Message-Signature")!;

    await expect(verifyEventSubMessage(id, timestamp, raw, signature, secret, Date.now())).resolves.toBe(true);
    await expect(verifyEventSubMessage(id, timestamp, new TextEncoder().encode('{"text":"Grusse"}'), signature,
      secret, Date.now())).resolves.toBe(false);
    await expect(verifyEventSubMessage(id, timestamp, raw, signature, secret, Date.now() + 601_000))
      .resolves.toBe(false);
  });

  it("routes raids by target broadcaster and other events by broadcaster", () => {
    expect(channelIdForEvent("channel.raid", { to_broadcaster_user_id: "42", broadcaster_user_id: "99" }))
      .toBe("42");
    expect(channelIdForEvent("channel.follow", { to_broadcaster_user_id: "42", broadcaster_user_id: "99" }))
      .toBe("99");
  });

  it("matches the complete per-type condition, including raid targets and follow moderators", () => {
    expect(eventSubConditionMatches("channel.raid", "42", { to_broadcaster_user_id: "42" })).toBe(true);
    expect(eventSubConditionMatches("channel.raid", "42", { to_broadcaster_user_id: "99" })).toBe(false);
    expect(eventSubConditionMatches("channel.follow", "42", {
      broadcaster_user_id: "42", moderator_user_id: "42"
    })).toBe(true);
    expect(eventSubConditionMatches("channel.follow", "42", {
      broadcaster_user_id: "42", moderator_user_id: "99"
    })).toBe(false);
    for (const type of ["channel.channel_points_custom_reward_redemption.add", "stream.online", "stream.offline"]) {
      expect(eventSubConditionMatches(type, "42", { broadcaster_user_id: "42" })).toBe(true);
      expect(eventSubConditionMatches(type, "42", { broadcaster_user_id: "99" })).toBe(false);
    }
  });

  it("routes what is no event for rules through its broadcaster condition", async () => {
    const cases = [
      { type: "channel.subscription.end", version: "1", condition: { broadcaster_user_id: "71" },
        event: { broadcaster_user_id: "71", user_id: "72" } },
      { type: "channel.chat.notification", version: "1", condition: {
        broadcaster_user_id: "71", user_id: "71"
      }, event: { broadcaster_user_id: "71", chatter_user_id: "72" } },
      { type: "channel.chat.message_delete", version: "1", condition: { broadcaster_user_id: "71", user_id: "71" },
        event: { broadcaster_user_id: "71", target_user_id: "72", message_id: "nachricht" } },
      { type: "channel.chat.clear_user_messages", version: "1", condition: { broadcaster_user_id: "71", user_id: "71" },
        event: { broadcaster_user_id: "71", target_user_id: "72" } }
    ];

    for (const fixture of cases) {
      const raw = new TextEncoder().encode(JSON.stringify({ subscription: {
        id: "fixture-subscription", type: fixture.type, version: fixture.version, status: "enabled",
        condition: fixture.condition, transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      }, event: fixture.event }));
      const signed = await signedHeaders(raw);
      signed.set("Twitch-Eventsub-Message-Type", "notification");
      signed.set("Twitch-Eventsub-Subscription-Type", fixture.type);
      signed.set("Twitch-Eventsub-Subscription-Version", fixture.version);
      const ingest = vi.fn(async () => "silent");
      const env = {
        EVENTSUB_SECRET: secret,
        PUBLIC_BASE_URL: "https://alertwerk.test",
        DIRECTORY: { getByName: () => { throw new Error("auxiliary signal must not call Directory"); } },
        CHANNEL: { getByName: (id: string) => {
          expect(id).toBe("71");
          return { ingest };
        } }
      } as unknown as WorkerEnvironment;

      const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
        method: "POST", headers: signed, body: raw
      }), env);

      expect(response.status).toBe(204);
      expect(ingest).toHaveBeenCalledWith(fixture.type, fixture.version,
        signed.get("Twitch-Eventsub-Message-Id"), Date.parse(signed.get("Twitch-Eventsub-Message-Timestamp")!),
        fixture.event, { eventSub: { subscriptionId: "fixture-subscription", condition: fixture.condition } });
      const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === fixture.type);
      expect(definition?.condition("71")).toEqual(fixture.condition);
      expect(eventSubConditionMatches(fixture.type, "71", fixture.condition)).toBe(true);
    }
  });

  it("answers a signed webhook challenge without touching a Durable Object", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({
      challenge: "challenge-value",
      subscription: {
        id: "subscription-id", type: "channel.follow", version: "2", status: "webhook_callback_verification_pending",
        condition: { broadcaster_user_id: "42", moderator_user_id: "42" },
        transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      }
    }));
    const signed = await signedHeaders(raw);
    signed.set("Twitch-Eventsub-Message-Type", "webhook_callback_verification");
    signed.set("Twitch-Eventsub-Subscription-Type", "channel.follow");
    signed.set("Twitch-Eventsub-Subscription-Version", "2");
    const noObjects = vi.fn(() => { throw new Error("challenge must not resolve a DO"); });
    const env = {
      EVENTSUB_SECRET: secret,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: noObjects },
      CHANNEL: { getByName: noObjects }
    } as unknown as WorkerEnvironment;

    const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signed, body: raw
    }), env);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("challenge-value");
    expect(noObjects).not.toHaveBeenCalled();
  });

  it("routes a raid to the target channel and preserves the first delivery timestamp", async () => {
    const event = {
      from_broadcaster_user_id: "99", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: "42", viewers: 5
    };
    const raw = new TextEncoder().encode(JSON.stringify({
      subscription: {
        id: "owned-raid-sub", type: "channel.raid", version: "1", status: "enabled",
        condition: { to_broadcaster_user_id: "42" },
        transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      },
      event
    }));
    const signed = await signedHeaders(raw);
    signed.set("Twitch-Eventsub-Message-Type", "notification");
    signed.set("Twitch-Eventsub-Subscription-Type", "channel.raid");
    signed.set("Twitch-Eventsub-Subscription-Version", "1");
    const ingest = vi.fn(async () => "accepted");
    const channel = { ingest };
    const env = {
      EVENTSUB_SECRET: secret,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: () => { throw new Error("EventSub notifications must not call Directory"); } },
      CHANNEL: { getByName: (id: string) => { expect(id).toBe("42"); return channel; } }
    } as unknown as WorkerEnvironment;

    const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signed, body: raw
    }), env);

    expect(response.status).toBe(204);
    expect(ingest).toHaveBeenCalledWith("channel.raid", "1", signed.get("Twitch-Eventsub-Message-Id"),
      Date.parse(signed.get("Twitch-Eventsub-Message-Timestamp")!), event, {
        eventSub: { subscriptionId: "owned-raid-sub", condition: { to_broadcaster_user_id: "42" } }
      });
  });

  it("sends subscription ownership validation to the channel ingest without a Directory lookup", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({
      subscription: {
        id: "foreign-sub", type: "channel.follow", version: "2", status: "enabled",
        condition: { broadcaster_user_id: "42", moderator_user_id: "42" },
        transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      },
      event: { broadcaster_user_id: "42", user_id: "50" }
    }));
    const signed = await signedHeaders(raw);
    signed.set("Twitch-Eventsub-Message-Type", "notification");
    signed.set("Twitch-Eventsub-Subscription-Type", "channel.follow");
    signed.set("Twitch-Eventsub-Subscription-Version", "2");
    const ingest = vi.fn(async (...args: unknown[]) => args.length === 6 ? "unsubscribed" : "invalid_input");
    const getChannel = vi.fn(() => ({ ingest }));
    const env = {
      EVENTSUB_SECRET: secret,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: () => { throw new Error("EventSub notifications must not call Directory"); } },
      CHANNEL: { getByName: getChannel }
    } as unknown as WorkerEnvironment;

    const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signed, body: raw
    }), env);

    expect(response.status).toBe(204);
    expect(getChannel).toHaveBeenCalledWith("42");
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest.mock.calls[0]?.[5]).toMatchObject({ eventSub: { subscriptionId: "foreign-sub" } });
  });

  it("delegates revocation invalidation to the channel DO", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({
      subscription: {
        id: "owned-follow-sub", type: "channel.follow", version: "2", status: "authorization_revoked",
        condition: { broadcaster_user_id: "42", moderator_user_id: "42" },
        transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      }
    }));
    const signed = await signedHeaders(raw);
    signed.set("Twitch-Eventsub-Message-Type", "revocation");
    signed.set("Twitch-Eventsub-Subscription-Type", "channel.follow");
    signed.set("Twitch-Eventsub-Subscription-Version", "2");
    const onRevocation = vi.fn(async () => "handled");
    const directoryLookup = vi.fn(() => { throw new Error("revocations must not call Directory directly"); });
    const env = {
      EVENTSUB_SECRET: secret,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: directoryLookup },
      CHANNEL: { getByName: () => ({ onRevocation }) }
    } as unknown as WorkerEnvironment;

    const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signed, body: raw
    }), env);

    expect(response.status).toBe(204);
    expect(onRevocation).toHaveBeenCalledWith("channel.follow", "2",
      { broadcaster_user_id: "42", moderator_user_id: "42" }, "authorization_revoked", "owned-follow-sub");
    expect(directoryLookup).not.toHaveBeenCalled();
  });

  it("returns 204 for a signed but unprocessable payload and 503 for an invalid secret", async () => {
    const malformed = new TextEncoder().encode("{");
    const signedMalformed = await signedHeaders(malformed);
    signedMalformed.set("Twitch-Eventsub-Message-Type", "notification");
    const noObjects = vi.fn(() => { throw new Error("unprocessible payload must not resolve a DO"); });
    const validEnv = {
      EVENTSUB_SECRET: secret, PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: noObjects }, CHANNEL: { getByName: noObjects }
    } as unknown as WorkerEnvironment;
    const malformedResponse = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signedMalformed, body: malformed
    }), validEnv);
    const invalidSecretResponse = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", body: malformed
    }), { ...validEnv, EVENTSUB_SECRET: "short" } as WorkerEnvironment);

    expect(malformedResponse.status).toBe(204);
    expect(invalidSecretResponse.status).toBe(503);
    expect(noObjects).not.toHaveBeenCalled();
  });

  it("derives message type from the signed body and ignores a contradictory header", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({
      subscription: {
        id: "owned-follow-sub", type: "channel.follow", version: "2", status: "enabled",
        condition: { broadcaster_user_id: "42", moderator_user_id: "42" },
        transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" }
      }, event: { broadcaster_user_id: "42", user_id: "50" }
    }));
    const signed = await signedHeaders(raw);
    signed.set("Twitch-Eventsub-Message-Type", "revocation");
    const ingest = vi.fn(async () => "accepted");
    const env = {
      EVENTSUB_SECRET: secret, PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: () => { throw new Error("notification path must not call Directory"); } },
      CHANNEL: { getByName: () => ({ ingest }) }
    } as unknown as WorkerEnvironment;
    const response = await handleRequest(new Request("https://alertwerk.test/eventsub", {
      method: "POST", headers: signed, body: raw
    }), env);

    expect(response.status).toBe(204);
    expect(ingest).not.toHaveBeenCalled();
  });
});
