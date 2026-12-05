import { describe, expect, it, vi } from "vitest";
import { createAbortAwareGate } from "../abort-aware-gate";
import {
  createAppAccessToken,
  EVENTSUB_DEFINITIONS,
  getChannelInfo,
  getChannelFollowers,
  getModerators,
  getSubscriptions,
  getSubscriptionsPage,
  getVips,
  getStreams,
  getUserByLogin,
  getUsers,
  reconcileEventSubSubscriptions,
  exchangeAuthorizationCode,
  validateUserToken,
  refreshUserToken,
  isValidEventSubSecret,
  type EventSubCreateIntent
} from "../../src/twitch";

const fixtureEventSubDefinitions = EVENTSUB_DEFINITIONS.slice(0, 5);
const reconcileFixtureSubscriptions = (input: Parameters<typeof reconcileEventSubSubscriptions>[0]) =>
  reconcileEventSubSubscriptions({ ...input, definitions: fixtureEventSubDefinitions });

describe("Twitch Helix and EventSub helpers", () => {
  it("pages broadcaster subscriptions with a user token and returns each Helix cursor", async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), authorization: new Headers(init.headers).get("Authorization") });
      const cursor = new URL(String(input)).searchParams.get("after");
      return Response.json(cursor === null
        ? { data: [{ user_id: "fixture-subscriber" }], pagination: { cursor: "fixture-cursor" } }
        : { data: [{ user_id: "fixture-subscriber-two" }], pagination: {} });
    });

    await expect(getSubscriptionsPage("user-token", "client-id", "71", null, fetcher))
      .resolves.toEqual({ data: [{ user_id: "fixture-subscriber" }], cursor: "fixture-cursor" });
    await expect(getSubscriptionsPage("user-token", "client-id", "71", "fixture-cursor", fetcher))
      .resolves.toEqual({ data: [{ user_id: "fixture-subscriber-two" }], cursor: null });

    expect(calls.map((call) => {
      const url = new URL(call.url);
      return [url.pathname, url.searchParams.get("broadcaster_id"), url.searchParams.get("first"),
        url.searchParams.get("after")];
    })).toEqual([
      ["/helix/subscriptions", "71", "100", null],
      ["/helix/subscriptions", "71", "100", "fixture-cursor"]
    ]);
    expect(calls.every((call) => call.authorization === "Bearer user-token")).toBe(true);
  });

  it("classifies a rejected subscriptions-page token as a user-token failure", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));

    await expect(getSubscriptionsPage("bad-token", "client-id", "71", null, fetcher))
      .rejects.toThrow("twitch_user_token_rejected");
  });

  it("accepts null scopes in token and validation responses as empty scope lists", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/validate")
      ? Response.json({ client_id: "client-id", user_id: "42", login: "caster", scopes: null, expires_in: 3600 })
      : Response.json({ access_token: "user-token", refresh_token: "refresh-token", scope: null, expires_in: 3600 }));

    const token = await exchangeAuthorizationCode({
      clientId: "client-id", clientSecret: "client-secret", code: "auth-code",
      redirectUri: "https://alertwerk.test/auth/callback", fetcher
    });
    const identity = await validateUserToken(token.accessToken, fetcher);

    expect(token.scopes).toEqual([]);
    expect(identity.scopes).toEqual([]);
  });

  it("identifies a revoked refresh token from Twitch's 401 response", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));

    await expect(refreshUserToken({
      clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token", generation: 1, fetcher
    })).rejects.toThrow("twitch_token_revoked");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("recognizes only Twitch's invalid refresh token message as revocation", async () => {
    const invalid = vi.fn(async () => Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 }));
    const unrelated = vi.fn(async () => Response.json({ status: 400, message: "Invalid client" }, { status: 400 }));

    await expect(refreshUserToken({
      clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token", generation: 1, fetcher: invalid
    })).rejects.toThrow("twitch_token_revoked");
    await expect(refreshUserToken({
      clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token", generation: 1, fetcher: unrelated
    })).rejects.toThrow("twitch_auth_failed");
  });

  it("accepts only printable ASCII EventSub secrets from ten through one hundred characters", () => {
    expect(isValidEventSubSecret("abcdefghij")).toBe(true);
    expect(isValidEventSubSecret("space secret")).toBe(true);
    expect(isValidEventSubSecret("x".repeat(100))).toBe(true);
    expect(isValidEventSubSecret("short")).toBe(false);
    expect(isValidEventSubSecret("é".repeat(10))).toBe(false);
    expect(isValidEventSubSecret("x".repeat(101))).toBe(false);
  });

  it("creates an app token and wraps Users, Channel info, and Streams with bounded manual requests", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith("/oauth2/token")) {
        return Response.json({ access_token: "app-token", expires_in: 3600 });
      }
      const url = new URL(String(input));
      const data = url.pathname.endsWith("/channels") ? [{ broadcaster_id: "1234", game_name: "Test" }]
        : url.pathname.endsWith("/streams") ? [{ user_id: "1234", type: "live" }]
          : [{ id: "1234", login: "caster", display_name: "Caster", profile_image_url: "https://static-cdn.jtvnw.net/avatar.png" }];
      return Response.json({ data });
    });

    const token = await createAppAccessToken("client-id", "client-secret", fetcher);
    await expect(getUsers(token.accessToken, "client-id", ["1234"], fetcher)).resolves.toHaveLength(1);
    await expect(getUsers(token.accessToken, "client-id", Array.from({ length: 101 }, (_, index) => String(index + 1)), fetcher))
      .rejects.toThrow("invalid_user_batch");
    await expect(getUserByLogin(token.accessToken, "client-id", "caster", fetcher)).resolves.toMatchObject({ id: "1234" });
    await expect(getChannelInfo(token.accessToken, "client-id", "1234", fetcher)).resolves.toMatchObject({ game_name: "Test" });
    await expect(getStreams(token.accessToken, "client-id", ["1234"], fetcher)).resolves.toMatchObject([{ type: "live" }]);

    expect(token.expiresAt).toBeGreaterThan(Date.now());
    expect(calls.map((call) => call.url)).toEqual([
      "https://id.twitch.tv/oauth2/token",
      "https://api.twitch.tv/helix/users?id=1234",
      "https://api.twitch.tv/helix/users?login=caster",
      "https://api.twitch.tv/helix/channels?broadcaster_id=1234",
      "https://api.twitch.tv/helix/streams?user_id=1234"
    ]);
    expect(calls.every((call) => call.init.redirect === "manual" && call.init.signal instanceof AbortSignal)).toBe(true);
  });

  it("uses a user token for batched role lookups and distinguishes a rejected user token", async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), authorization: new Headers(init.headers).get("Authorization") });
      return Response.json({ data: [{ user_id: "2345" }] });
    });

    for (const lookup of [getModerators, getVips, getSubscriptions]) {
      await expect(lookup("user-token", "client-id", "1234", ["2345", "3456"], fetcher)).resolves.toHaveLength(1);
    }
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.authorization === "Bearer user-token")).toBe(true);
    await expect(getChannelFollowers("user-token", "client-id", "1234", ["2345"], fetcher)).resolves.toHaveLength(1);
    expect(calls).toHaveLength(4);
    for (const call of calls.slice(0, 3)) {
      expect(new URL(call.url).searchParams.getAll("user_id")).toEqual(["2345", "3456"]);
    }
    expect(new URL(calls[3]!.url).searchParams.getAll("user_id")).toEqual(["2345"]);
    await expect(getChannelFollowers("user-token", "client-id", "1234", ["2345", "3456"], fetcher))
      .rejects.toThrow("invalid_user_filter");

    const rejected = vi.fn(async () => new Response(null, { status: 401 }));
    await expect(getChannelFollowers("bad-token", "client-id", "1234", ["2345"], rejected))
      .rejects.toThrow("twitch_user_token_rejected");
  });

  it("reconciles desired subscriptions and deletes only stale ids owned by the channel", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    let created = 0;
    const callback = "https://alertwerk.test/eventsub";
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      calls.push({ url, method, body: typeof init.body === "string" ? init.body : undefined });
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [
          { id: "owned-stale", type: "channel.subscribe", version: "1", status: "enabled",
            condition: { broadcaster_user_id: "1234" }, transport: { method: "webhook", callback } },
          { id: "foreign-stale", type: "channel.shoutout.create", version: "1", status: "enabled",
            condition: { broadcaster_user_id: "1234", moderator_user_id: "1234" }, transport: { method: "webhook", callback } },
          { id: "foreign-follow", type: "channel.follow", version: "2", status: "enabled",
            condition: { broadcaster_user_id: "1234", moderator_user_id: "1234" }, transport: { method: "webhook", callback } }
        ] });
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      created += 1;
      return Response.json({ data: [{ id: `owned-new-${created}` }] }, { status: 202 });
    });

    const result = await reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: ["owned-stale"] }, fetcher
    });

    expect(result.created).toBe(4);
    expect(result.removed).toBe(1);
    expect(result.state.ids).toEqual(["owned-new-1", "owned-new-2", "owned-new-3", "owned-new-4"]);
    expect(result.state.observedIds).toEqual(["foreign-follow"]);
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      "https://api.twitch.tv/helix/eventsub/subscriptions?id=owned-stale"
    ]);
    expect(calls.every((call) => call.url.startsWith("https://api.twitch.tv/helix/")
      ? true : call.url.startsWith("https://id.twitch.tv/"))).toBe(true);
    expect(calls.filter((call) => new URL(call.url).pathname.endsWith("/eventsub/subscriptions")).every((call) =>
      !new URL(call.url).searchParams.has("first"))).toBe(true);
  });

  it("reports actual enabled subscription types and excludes verification-pending subscriptions", async () => {
    const callback = "https://alertwerk.test/eventsub";
    const definitions = EVENTSUB_DEFINITIONS.slice(2, 4);
    const current = [
      { id: "enabled-subscribe", type: "channel.subscribe", version: "1", status: "enabled",
        condition: definitions[0]!.condition("1234"), transport: { method: "webhook", callback } },
      { id: "pending-end", type: "channel.subscription.end", version: "1",
        status: "webhook_callback_verification_pending", condition: definitions[1]!.condition("1234"),
        transport: { method: "webhook", callback } }
    ];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if ((init.method ?? "GET") === "GET") return Response.json({ data: current, pagination: {} });
      throw new Error("unexpected_eventsub_mutation");
    });

    const result = await reconcileEventSubSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] }, definitions, fetcher
    });

    expect(result.state.enabledTypesById).toEqual({ "enabled-subscribe": "channel.subscribe" });
    expect(result.failedTypes).toEqual([]);
  });

  it("persists an enabled-type change when retained subscription IDs are unchanged", async () => {
    const callback = "https://alertwerk.test/eventsub";
    const secret = "eventsub-secret-which-is-long-enough";
    const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === "channel.subscribe");
    if (!definition) throw new Error("missing_subscribe_eventsub_definition");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const secretVersion = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const state = { ids: ["owned-subscribe"], secretVersions: { "owned-subscribe": secretVersion },
      enabledTypesById: {} };
    let persisted: { ids: string[]; enabledTypesById?: Record<string, string> } | null = null;
    const fetcher = vi.fn(async () => Response.json({ data: [{ id: "owned-subscribe",
      type: definition.type, version: definition.version, status: "enabled",
      condition: definition.condition("1234"), transport: { method: "webhook", callback } }] }));

    const result = await reconcileEventSubSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret, state,
      persistState: (nextState) => { persisted = nextState; },
      definitions: [definition], fetcher
    });

    expect(result.state.enabledTypesById).toEqual({ "owned-subscribe": "channel.subscribe" });
    expect(persisted).toMatchObject({ enabledTypesById: { "owned-subscribe": "channel.subscribe" } });
  });

  it("reports verification-pending creates that need a follow-up status check", async () => {
    const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === "channel.subscribe");
    if (!definition) throw new Error("missing_subscribe_eventsub_definition");
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) =>
      (init.method ?? "GET") === "GET" ? Response.json({ data: [] })
        : Response.json({ data: [{ id: "pending-subscribe", status: "webhook_callback_verification_pending" }] },
          { status: 202 }));

    const result = await reconcileEventSubSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback: "https://alertwerk.test/eventsub",
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] }, definitions: [definition], fetcher
    });

    expect(result.state.ids).toEqual(["pending-subscribe"]);
    expect(result).toHaveProperty("pendingTypes", ["channel.subscribe"]);
  });

  it("recreates owned subscriptions when the EventSub signing secret changes", async () => {
    const callback = "https://alertwerk.test/eventsub";
    const current: Array<Record<string, unknown>> = [];
    let created = 0;
    let persisted: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> } = { ids: [] };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") return Response.json({ data: current });
      if (method === "DELETE") {
        const id = new URL(String(input)).searchParams.get("id");
        const index = current.findIndex((item) => item.id === id);
        if (index >= 0) current.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      created += 1;
      const requestBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      const transport = requestBody.transport as Record<string, unknown>;
      const item = { id: `rotated-${created}`, ...requestBody, status: "enabled", transport: { ...transport } };
      current.push(item);
      return Response.json({ data: [item] }, { status: 202 });
    });
    const reconcile = (secret: string) => reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback, secret,
      state: persisted,
      persistState: (state) => { persisted = state; },
      fetcher
    });

    const initial = await reconcile("first signing secret");
    const rotated = await reconcile("second signing secret");

    expect(initial.created).toBe(5);
    expect(rotated).toMatchObject({ created: 5, removed: 5 });
    expect(rotated.state.ids).toHaveLength(5);
    expect(rotated.state.ids.every((id) => id.startsWith("rotated-"))).toBe(true);
    expect(Object.keys(rotated.state.secretVersions ?? {})).toEqual(rotated.state.ids);
    expect(Object.values(rotated.state.secretVersions ?? {}).every((value) => /^[0-9a-f]{64}$/u.test(value))).toBe(true);
    expect(JSON.stringify(rotated.state)).not.toContain("second signing secret");
  });

  it("stops reconciliation before Twitch mutations after the owning channel is suspended", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push(method);
      return Response.json({ data: [] });
    });

    await expect(reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id",
      callback: "https://alertwerk.test/eventsub", secret: "eventsub-secret-which-is-long-enough",
      state: { ids: [] }, isCurrent: () => false, fetcher
    })).rejects.toThrow("eventsub_reconcile_superseded");

    expect(calls).toEqual(["GET"]);
  });

  it("cleans up a subscription created while a reconcile is being suspended", async () => {
    const calls: string[] = [];
    let current = true;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push(method);
      if (method === "GET") return Response.json({ data: [] });
      if (method === "POST") {
        current = false;
        return Response.json({ data: [{ id: "created-subscription" }] }, { status: 202 });
      }
      return new Response(null, { status: 204 });
    });

    await expect(reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id",
      callback: "https://alertwerk.test/eventsub", secret: "eventsub-secret-which-is-long-enough",
      state: { ids: [] }, isCurrent: () => current, fetcher
    })).rejects.toThrow("eventsub_reconcile_superseded");

    expect(calls).toEqual(["GET", "POST", "DELETE"]);
  });

  it("deletes a subscription when rule types change while Helix create is still in flight", async () => {
    const calls: string[] = [];
    let current = true;
    let createStarted!: () => void;
    const started = new Promise<void>((resolve) => { createStarted = resolve; });
    const createGate = createAbortAwareGate<void>();
    const persisted = vi.fn();
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push(method);
      if (method === "GET") return Response.json({ data: [] });
      if (method === "POST") {
        createStarted();
        await createGate.wait(init.signal);
        return Response.json({ data: [{ id: "stale-type-subscription" }] }, { status: 202 });
      }
      return new Response(null, { status: 204 });
    });
    const reconciliation = reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id",
      callback: "https://alertwerk.test/eventsub", secret: "eventsub-secret-which-is-long-enough",
      state: { ids: [] }, isCurrent: () => current, persistState: persisted, fetcher
    });

    await started;
    current = false;
    createGate.release();
    await expect(reconciliation).rejects.toThrow("eventsub_reconcile_superseded");

    expect(calls).toEqual(["GET", "POST", "DELETE"]);
    expect(persisted).not.toHaveBeenCalled();
  });

  it("persists successful subscription creates, resumes partial failures, and retains pending challenges", async () => {
    const callback = "https://alertwerk.test/eventsub";
    const calls: Array<{ url: string; method: string }> = [];
    const current: Array<Record<string, unknown>> = [];
    let created = 0;
    let failSecondCreate = true;
    let persisted = { ids: [] as string[] };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      calls.push({ url, method });
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: current, pagination: {} });
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (failSecondCreate && created === 1) {
        failSecondCreate = false;
        return Response.json({ error: "temporary" }, { status: 503 });
      }
      created += 1;
      const requestBody = JSON.parse(String(init.body)) as {
        type: string; version: string; condition: Record<string, string>; transport: { method: string; callback: string }
      };
      const item = { id: `new-${created}`, ...requestBody, status: "webhook_callback_verification_pending" };
      current.push(item);
      return Response.json({ data: [item] }, { status: 202 });
    });
    const input = {
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: persisted,
      persistState: (state: { ids: string[] }) => { persisted = state; }, fetcher
    };

    const partial = await reconcileFixtureSubscriptions(input);
    expect(partial.failedTypes).toContain("channel.follow");
    expect(partial.state.ids.length).toBeGreaterThan(1);
    persisted = partial.state;

    const resumed = await reconcileFixtureSubscriptions({ ...input, state: persisted });

    expect(resumed.created).toBe(1);
    expect(resumed.state.ids).toHaveLength(partial.state.ids.length + 1);
    expect(resumed.state.ids).toContain("new-1");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(
      partial.created + partial.failedTypes.length + 1);
  });

  it("stops when a revocation or newer reconcile invalidates the persistence generation", async () => {
    const callback = "https://alertwerk.test/eventsub";
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && (init.method ?? "GET") === "GET") {
        return Response.json({ data: [] });
      }
      return Response.json({ data: [{ id: "new-owned-id", status: "webhook_callback_verification_pending" }] },
        { status: 202 });
    });

    await expect(reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] },
      persistState: () => false, fetcher
    })).rejects.toThrow("eventsub_reconcile_superseded");
    expect(fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(1);
    expect(fetcher.mock.calls.filter((call) => call[1]?.method === "DELETE")).toHaveLength(1);
  });

  it("confirms a concurrent 409 subscription by exact callback and condition, then continues", async () => {
    const callback = "https://alertwerk.test/eventsub";
    let listCalls = 0;
    let created = 0;
    let conflicted = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        listCalls += 1;
        return Response.json({ data: listCalls === 1 ? [] : [{
          id: "concurrent-raid", type: "channel.raid", version: "1", status: "enabled",
          condition: { to_broadcaster_user_id: "1234" },
          transport: { method: "webhook", callback }
        }] });
      }
      if (method === "POST" && !conflicted) {
        conflicted = true;
        return Response.json({ error: "subscription already exists" }, { status: 409 });
      }
      created += 1;
      return Response.json({ data: [{ id: `created-${created}` }] }, { status: 202 });
    });
    let persisted: { ids: string[]; observedIds?: string[] } = { ids: [] };

    const result = await reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] },
      persistState: (state) => { persisted = state; }, fetcher
    });

    expect(result.created).toBe(4);
    expect(result.state.ids).toEqual(["created-1", "created-2", "created-3", "created-4"]);
    expect(result.state.observedIds).toEqual(["concurrent-raid"]);
    expect(persisted.observedIds).toEqual(["concurrent-raid"]);
  });

  it("clears the matching create intent when a definitive rejection arrives after supersession", async () => {
    const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === "channel.chat.message");
    if (!definition) throw new Error("missing_chat_eventsub_definition");
    const callback = "https://alertwerk.test/eventsub";
    const condition = definition.condition("1234");
    let generation = 1;
    let pending: ({ generation: number } & EventSubCreateIntent) | null = null;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") return Response.json({ data: pending ? [{ id: "another-actor", type: definition.type,
        version: definition.version, status: "enabled", condition,
        transport: { method: "webhook", callback } }] : [] });
      generation += 1;
      return new Response(null, { status: 409 });
    });
    const matches = (intent: EventSubCreateIntent) => pending?.generation === 1 &&
      intent.type === pending.type && intent.version === pending.version && intent.callback === pending.callback &&
      JSON.stringify(intent.condition) === JSON.stringify(pending.condition) &&
      intent.secretVersion === pending.secretVersion && JSON.stringify(intent.baselineIds) ===
        JSON.stringify(pending.baselineIds);

    await expect(reconcileEventSubSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] }, definitions: [definition],
      isCurrent: () => generation === 1,
      onCreateIntent: (intent) => { pending = { ...intent, generation }; },
      onCreateRejected: (intent) => { if (matches(intent)) pending = null; },
      fetcher
    })).rejects.toThrow("eventsub_reconcile_superseded");
    expect(pending).toBeNull();
    expect(fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(1);
  });

  it("clears pending chat intents on HTTP 401 and other definitive create rejections", async () => {
    const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === "channel.chat.message");
    if (!definition) throw new Error("missing_chat_eventsub_definition");
    for (const status of [401, 400]) {
      const callback = "https://alertwerk.test/eventsub";
      let pending: EventSubCreateIntent | null = null;
      let rejected = 0;
      const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) =>
        init.method === "POST" ? new Response(null, { status }) : Response.json({ data: [] }));
      const run = reconcileEventSubSubscriptions({
        channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
        secret: "eventsub-secret-which-is-long-enough", state: { ids: [] }, definitions: [definition],
        onCreateIntent: (intent) => { pending = intent; },
        onCreateRejected: (intent) => {
          expect(pending).toMatchObject(intent);
          pending = null;
          rejected += 1;
        },
        fetcher
      });
      if (status === 401) await expect(run).rejects.toThrow("twitch_app_token_rejected");
      else await expect(run).resolves.toMatchObject({ failedTypes: ["channel.chat.message"] });
      expect(pending).toBeNull();
      expect(rejected).toBe(1);
    }
  });

  it("continues creating later subscriptions after one transport failure", async () => {
    const definitions = EVENTSUB_DEFINITIONS.slice(0, 2);
    let postCount = 0;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      if ((init.method ?? "GET") === "GET") return Response.json({ data: [] });
      postCount += 1;
      if (postCount === 1) throw new TypeError("temporary_network_failure");
      return Response.json({ data: [{ id: "later-owned", status: "enabled" }] }, { status: 202 });
    });

    const result = await reconcileEventSubSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback: "https://alertwerk.test/eventsub",
      secret: "eventsub-secret-which-is-long-enough", state: { ids: [] }, definitions, fetcher
    });

    expect(result.created).toBe(1);
    expect(result.failedTypes).toEqual([definitions[0]!.type]);
    expect(result.state.ids).toEqual(["later-owned"]);
    expect(postCount).toBe(2);
  });

  it("treats a concurrent 404 deletion as already removed and completes reconciliation", async () => {
    const callback = "https://alertwerk.test/eventsub";
    let created = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [{
          id: "owned-stale", type: "channel.subscribe", version: "1", status: "enabled",
          condition: { broadcaster_user_id: "1234" }, transport: { method: "webhook", callback }
        }] });
      }
      if (method === "DELETE") return Response.json({ error: "not found" }, { status: 404 });
      created += 1;
      return Response.json({ data: [{ id: `created-${created}` }] }, { status: 202 });
    });

    const result = await reconcileFixtureSubscriptions({
      channelId: "1234", appToken: "app-token", clientId: "client-id", callback,
      secret: "eventsub-secret-which-is-long-enough", state: { ids: ["owned-stale"] }, fetcher
    });

    expect(result.created).toBe(5);
    expect(result.state.ids).toEqual(["created-1", "created-2", "created-3", "created-4", "created-5"]);
    expect(result.state.ids).not.toContain("owned-stale");
  });
});
