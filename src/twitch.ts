import { constantTimeEqual, hmacHex } from "./crypto";

export type TwitchFetch = typeof fetch;

export interface AppToken {
  accessToken: string;
  expiresAt: number;
}

export interface UserToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  generation: number;
}

export interface ChatSendResult {
  sent: boolean;
  status: number;
  dropReason?: string;
  unknown?: boolean;
}

export interface EventSubSubscription {
  id: string;
  type: string;
  version: string;
  status: string;
  condition: Record<string, unknown>;
  transport?: { method?: string; callback?: string };
}

export interface SubscriptionState {
  ids: string[];
  observedIds?: string[];
  secretVersions?: Record<string, string>;
  enabledTypesById?: Record<string, string>;
}

export interface SubscriptionDefinition {
  type: string;
  version: string;
  condition(channelId: string): Record<string, string>;
}

export interface EventSubCreateIntent {
  type: string;
  version: string;
  condition: Record<string, string>;
  callback: string;
  baselineIds: string[];
  secretVersion: string;
}

export const EVENTSUB_DEFINITIONS: readonly SubscriptionDefinition[] = [
  { type: "channel.raid", version: "1", condition: (id) => ({ to_broadcaster_user_id: id }) },
  { type: "channel.follow", version: "2", condition: (id) => ({ broadcaster_user_id: id, moderator_user_id: id }) },
  { type: "channel.subscribe", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.subscription.end", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.subscription.gift", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.subscription.message", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.chat.notification", version: "1", condition: (id) => ({ broadcaster_user_id: id, user_id: id }) },
  { type: "channel.cheer", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.bits.use", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  {
    type: "channel.channel_points_custom_reward_redemption.add", version: "1",
    condition: (id) => ({ broadcaster_user_id: id })
  },
  { type: "channel.shoutout.create", version: "1", condition: (id) => ({ broadcaster_user_id: id, moderator_user_id: id }) },
  { type: "channel.shoutout.receive", version: "1", condition: (id) => ({ broadcaster_user_id: id, moderator_user_id: id }) },
  { type: "channel.hype_train.begin", version: "2", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.hype_train.progress", version: "2", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.hype_train.end", version: "2", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "channel.chat.message", version: "1", condition: (id) => ({ broadcaster_user_id: id, user_id: id }) },
  { type: "channel.chat.message_delete", version: "1", condition: (id) => ({ broadcaster_user_id: id, user_id: id }) },
  { type: "channel.chat.clear_user_messages", version: "1", condition: (id) => ({ broadcaster_user_id: id, user_id: id }) },
  { type: "stream.online", version: "1", condition: (id) => ({ broadcaster_user_id: id }) },
  { type: "stream.offline", version: "1", condition: (id) => ({ broadcaster_user_id: id }) }
];

/** That messages were removed from the chat. Only widgets ask for these: they are no events for rules, so `EventType` lacks them. */
export const CHAT_MODERATION_TYPES = ["channel.chat.message_delete", "channel.chat.clear_user_messages"] as const;
export type ChatModerationType = typeof CHAT_MODERATION_TYPES[number];

export function isChatModerationType(type: unknown): type is ChatModerationType {
  return CHAT_MODERATION_TYPES.some((known) => known === type);
}

/** What a channel without a slot for the chat does not subscribe to. The slot itself depends on the first one only. */
export const CHAT_SLOT_TYPES: ReadonlySet<string> = new Set(["channel.chat.message", ...CHAT_MODERATION_TYPES]);

export function eventSubConditionMatches(type: string, channelId: string,
  condition: Record<string, unknown>): boolean {
  const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === type);
  if (!definition) return false;
  const expected = definition.condition(channelId);
  return Object.keys(expected).length === Object.keys(condition).length &&
    Object.entries(expected).every(([key, value]) => condition[key] === value);
}

export function isValidEventSubSecret(value: unknown): value is string {
  return typeof value === "string" && /^[\x20-\x7e]{10,100}$/u.test(value);
}

async function eventSubSecretVersion(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const OAUTH_REQUIRED_SCOPES = [
  "moderator:read:followers",
  "channel:read:subscriptions",
  "bits:read",
  "channel:read:redemptions",
  "moderator:read:shoutouts",
  "channel:read:hype_train",
  "user:read:chat",
  "user:write:chat",
  "user:bot",
  "moderation:read",
  "channel:read:vips"
] as const;

const encoder = new TextEncoder();
const EVENTSUB_FRESHNESS_MS = 10 * 60_000;
const TWITCH_API = "https://api.twitch.tv/helix";
const TWITCH_ID = "https://id.twitch.tv/oauth2";

export async function verifyEventSubMessage(
  messageId: string,
  timestamp: string,
  rawBody: Uint8Array,
  signature: string,
  secret: string,
  nowMs = Date.now()
): Promise<boolean> {
  if (!messageId || messageId.length > 256 || !secret || !Number.isSafeInteger(nowMs) ||
      !/^sha256=[0-9a-f]{64}$/iu.test(signature)) return false;
  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > EVENTSUB_FRESHNESS_MS) return false;
  const prefix = encoder.encode(messageId + timestamp);
  const bytes = new Uint8Array(prefix.byteLength + rawBody.byteLength);
  bytes.set(prefix);
  bytes.set(rawBody, prefix.byteLength);
  const expected = `sha256=${await hmacHex(secret, bytes)}`;
  return constantTimeEqual(expected.toLowerCase(), signature.toLowerCase());
}

export function channelIdForEvent(type: unknown, event: unknown): string | null {
  if (!isRecord(event)) return null;
  const key = type === "channel.raid" ? "to_broadcaster_user_id" : "broadcaster_user_id";
  const value = event[key];
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value) ? value : null;
}

export async function createAppAccessToken(
  clientId: string,
  clientSecret: string,
  fetcher: TwitchFetch = fetch
): Promise<AppToken> {
  if (!clientId || !clientSecret) throw new Error("twitch_credentials_missing");
  const response = await fetcher(`${TWITCH_ID}/token`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
    signal: AbortSignal.timeout(2_000)
  });
  const body = await responseJson(response, [200]);
  if (!isRecord(body) || typeof body.access_token !== "string" || !body.access_token ||
      !Number.isSafeInteger(body.expires_in) || (body.expires_in as number) < 1) {
    throw new Error("invalid_app_token_response");
  }
  return { accessToken: body.access_token, expiresAt: Date.now() + (body.expires_in as number) * 1000 };
}

export async function getUsers(accessToken: string, clientId: string, ids: string[], fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  if (ids.length < 1 || ids.length > 100 || ids.some((id) => !/^[0-9]{1,25}$/u.test(id))) {
    throw new TypeError("invalid_user_batch");
  }
  const params = new URLSearchParams();
  for (const id of ids) params.append("id", id);
  return helixData(`/users?${params}`, accessToken, clientId, fetcher);
}

export async function getModerators(accessToken: string, clientId: string, broadcasterId: string, userIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  return helixData(userFilteredPath("/moderation/moderators", broadcasterId, userIds), accessToken, clientId, fetcher,
    "user");
}

export async function getVips(accessToken: string, clientId: string, broadcasterId: string, userIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  return helixData(userFilteredPath("/channels/vips", broadcasterId, userIds), accessToken, clientId, fetcher, "user");
}

export async function getSubscriptions(accessToken: string, clientId: string, broadcasterId: string, userIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  return helixData(userFilteredPath("/subscriptions", broadcasterId, userIds), accessToken, clientId, fetcher, "user");
}

export async function getSubscriptionsPage(accessToken: string, clientId: string, broadcasterId: string,
  after: string | null, fetcher: TwitchFetch = fetch): Promise<{ data: unknown[]; cursor: string | null }> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId, first: "100" });
  if (after) params.set("after", after);
  const body = await helixJson(`/subscriptions?${params}`, accessToken, clientId, fetcher, [200], "GET", undefined,
    "user");
  if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("invalid_helix_response");
  const pagination = isRecord(body.pagination) ? body.pagination : {};
  return { data: body.data, cursor: typeof pagination.cursor === "string" ? pagination.cursor : null };
}

export async function getChannelFollowers(accessToken: string, clientId: string, broadcasterId: string, userIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  if (userIds.length !== 1) throw new TypeError("invalid_user_filter");
  return helixData(userFilteredPath("/channels/followers", broadcasterId, userIds), accessToken, clientId, fetcher,
    "user");
}

export async function getUserByLogin(accessToken: string, clientId: string, login: string,
  fetcher: TwitchFetch = fetch): Promise<unknown | null> {
  const data = await helixData(`/users?login=${encodeURIComponent(login)}`, accessToken, clientId, fetcher);
  return data[0] ?? null;
}

export async function getUsersByLogins(accessToken: string, clientId: string, logins: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  if (logins.length < 1 || logins.length > 100 || logins.some((login) => !/^[a-z0-9_]{1,25}$/iu.test(login))) {
    throw new TypeError("invalid_login_batch");
  }
  const params = new URLSearchParams();
  for (const login of logins) params.append("login", login.toLowerCase());
  return helixData(`/users?${params}`, accessToken, clientId, fetcher);
}

export async function getChannelInfo(accessToken: string, clientId: string, broadcasterId: string,
  fetcher: TwitchFetch = fetch): Promise<unknown | null> {
  const data = await getChannels(accessToken, clientId, [broadcasterId], fetcher);
  return data[0] ?? null;
}

export async function getChannels(accessToken: string, clientId: string, broadcasterIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  if (broadcasterIds.length < 1 || broadcasterIds.length > 100 ||
      broadcasterIds.some((id) => !/^[0-9]{1,25}$/u.test(id))) throw new TypeError("invalid_channel_batch");
  const params = new URLSearchParams();
  for (const id of broadcasterIds) params.append("broadcaster_id", id);
  return helixData(`/channels?${params}`, accessToken, clientId, fetcher);
}

export async function getStreams(accessToken: string, clientId: string, broadcasterIds: string[],
  fetcher: TwitchFetch = fetch): Promise<unknown[]> {
  const params = new URLSearchParams();
  for (const id of broadcasterIds) params.append("user_id", id);
  return helixData(`/streams?${params}`, accessToken, clientId, fetcher);
}

export async function listEventSubSubscriptions(accessToken: string, clientId: string,
  fetcher: TwitchFetch = fetch): Promise<EventSubSubscription[]> {
  const result: EventSubSubscription[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams();
    if (cursor) params.set("after", cursor);
    const body = await helixJson(`/eventsub/subscriptions?${params}`, accessToken, clientId, fetcher, [200]);
    if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("invalid_eventsub_list");
    for (const value of body.data) {
      if (isRecord(value) && typeof value.id === "string" && typeof value.type === "string" &&
          typeof value.version === "string" && typeof value.status === "string" && isRecord(value.condition)) {
        result.push(value as unknown as EventSubSubscription);
      }
    }
    const pagination = isRecord(body.pagination) ? body.pagination : null;
    cursor = pagination && typeof pagination.cursor === "string" && pagination.cursor ? pagination.cursor : null;
  } while (cursor);
  return result;
}

export async function reconcileEventSubSubscriptions(input: {
  channelId: string;
  appToken: string;
  clientId: string;
  callback: string;
  secret: string;
  state: SubscriptionState;
  definitions?: readonly SubscriptionDefinition[];
  isCurrent?: () => Promise<boolean> | boolean;
  persistState?: (state: SubscriptionState) => Promise<boolean | void> | boolean | void;
  onCreateIntent?: (intent: EventSubCreateIntent) => Promise<void> | void;
  onCreateRejected?: (intent: EventSubCreateIntent) => Promise<void> | void;
  onCreatePersisted?: (intent: EventSubCreateIntent, subscriptionId: string) => Promise<void> | void;
  fetcher?: TwitchFetch;
}): Promise<{ state: SubscriptionState; created: number; removed: number; failedTypes: string[];
  pendingTypes: string[] }> {
  const fetcher = input.fetcher ?? fetch;
  const assertCurrent = async (): Promise<void> => {
    if (input.isCurrent && !await input.isCurrent()) throw new Error("eventsub_reconcile_superseded");
  };
  const secretVersion = await eventSubSecretVersion(input.secret);
  const current = await listEventSubSubscriptions(input.appToken, input.clientId, fetcher);
  await assertCurrent();
  const desired = (input.definitions ?? EVENTSUB_DEFINITIONS).map((item) => ({
    type: item.type,
    version: item.version,
    condition: item.condition(input.channelId)
  })).sort((left, right) => Number(!left.type.startsWith("stream.")) - Number(!right.type.startsWith("stream.")));
  const own = new Set(input.state.ids.filter((id) => typeof id === "string"));
  const observed = new Set((input.state.observedIds ?? []).filter((id) => typeof id === "string"));
  const secretVersions = new Map(Object.entries(input.state.secretVersions ?? {}).filter(([id, version]) =>
    own.has(id) && typeof version === "string" && /^[0-9a-f]{64}$/u.test(version)));
  const currentIds = new Set(current.map((item) => item.id));
  const retained = new Set([...own].filter((id) => currentIds.has(id)));
  for (const id of secretVersions.keys()) {
    if (!retained.has(id)) secretVersions.delete(id);
  }
  const retainedObserved = new Set<string>();
  const matching = (item: EventSubSubscription, expected: typeof desired[number]): boolean =>
    subscriptionMatches(item, expected.type, expected.version, expected.condition, input.callback);
  for (const item of current) {
    if (desired.some((expected) => matching(item, expected))) {
      if (own.has(item.id)) retained.add(item.id);
      else retainedObserved.add(item.id);
    }
  }
  const available = [...current];
  const createdEnabledTypes = new Map<string, string>();
  const createdPendingTypes = new Set<string>();
  const enabledTypesByIdForAvailable = (): Record<string, string> => {
    const enabledTypesById: Record<string, string> = {};
    for (const item of available) {
      if (item.status !== "enabled") continue;
      const expected = desired.find((candidate) => matching(item, candidate));
      if (expected) enabledTypesById[item.id] = item.type;
    }
    for (const [id, type] of createdEnabledTypes) enabledTypesById[id] = type;
    return enabledTypesById;
  };
  const save = async (): Promise<void> => {
    await assertCurrent();
    const enabledTypesById = enabledTypesByIdForAvailable();
    const state = {
      ids: [...retained],
      ...(retainedObserved.size > 0 ? { observedIds: [...retainedObserved] } : {}),
      ...(secretVersions.size > 0 ? { secretVersions: Object.fromEntries(secretVersions) } : {}),
      ...(Object.keys(enabledTypesById).length > 0 ? { enabledTypesById } : {})
    };
    const persisted = await input.persistState?.(state);
    if (persisted === false) throw new Error("eventsub_reconcile_superseded");
  };
  const currentEnabledTypesById = enabledTypesByIdForAvailable();
  const previousEnabledTypesById = input.state.enabledTypesById ?? {};
  const enabledTypesChanged = Object.keys(currentEnabledTypesById).length !==
    Object.keys(previousEnabledTypesById).length || Object.entries(currentEnabledTypesById).some(([id, type]) =>
      previousEnabledTypesById[id] !== type);
  if (retained.size !== own.size || [...own].some((id) => !retained.has(id)) ||
      retainedObserved.size !== observed.size || [...observed].some((id) => !retainedObserved.has(id)) ||
      enabledTypesChanged) {
    await save();
  }
  const removedIds = current.filter((item) => own.has(item.id) && (
    !desired.some((expected) => matching(item, expected)) || secretVersions.get(item.id) !== secretVersion
  )).map((item) => item.id);
  let removed = 0;
  for (const item of current) if (removedIds.includes(item.id)) {
    const index = available.indexOf(item);
    if (index >= 0) available.splice(index, 1);
  }
  for (const id of removedIds) {
    const existing = current.find((item) => item.id === id);
    if (existing && (existing.status === "enabled" ||
        existing.status === "webhook_callback_verification_pending")) {
      await assertCurrent();
      if (await deleteEventSubSubscription(id, input.appToken, input.clientId, fetcher)) removed += 1;
    }
    retained.delete(id);
    secretVersions.delete(id);
    await save();
  }
  let created = 0;
  const failedTypes: string[] = [];
  for (const expected of desired) {
    const matches = available.filter((item) => matching(item, expected));
    matches.sort((left, right) => Number(own.has(right.id)) - Number(own.has(left.id)));
    const existing = matches[0];
    if (existing) {
      if (own.has(existing.id)) retained.add(existing.id);
      else retainedObserved.add(existing.id);
      for (const duplicate of matches.slice(1)) {
        if (!own.has(duplicate.id)) continue;
        await assertCurrent();
        if (await deleteEventSubSubscription(duplicate.id, input.appToken, input.clientId, fetcher)) removed += 1;
        available.splice(available.indexOf(duplicate), 1);
        retained.delete(duplicate.id);
        await save();
      }
      continue;
    }
    let body: unknown;
    let createRequested = false;
    const createIntent: EventSubCreateIntent = { ...expected, callback: input.callback,
      baselineIds: current.filter((item) => matching(item, expected)).map((item) => item.id), secretVersion };
    try {
      await assertCurrent();
      await input.onCreateIntent?.(createIntent);
      createRequested = true;
      body = await helixJson("/eventsub/subscriptions", input.appToken, input.clientId, fetcher, [202], "POST", {
        type: expected.type,
        version: expected.version,
        condition: expected.condition,
        transport: { method: "webhook", callback: input.callback, secret: input.secret }
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error.message === "eventsub_subscription_conflict") {
        await input.onCreateRejected?.(createIntent);
        const concurrent = await listEventSubSubscriptions(input.appToken, input.clientId, fetcher);
        await assertCurrent();
        const duplicate = concurrent.find((item) => matching(item, expected));
        if (!duplicate) { failedTypes.push(expected.type); continue; }
        available.push(duplicate);
        retainedObserved.add(duplicate.id);
        await save();
        continue;
      }
      if (!createRequested) throw error;
      if (error.message === "twitch_app_token_rejected") {
        await input.onCreateRejected?.(createIntent);
        throw error;
      }
      if (error.message.startsWith("eventsub_create_rejected_")) {
        await input.onCreateRejected?.(createIntent);
        failedTypes.push(expected.type);
        continue;
      }
      if (error.message === "eventsub_reconcile_superseded") throw error;
      failedTypes.push(expected.type);
      continue;
    }
    if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("invalid_eventsub_create");
    const inserted = body.data.find((row) => isRecord(row) && typeof row.id === "string");
    if (!inserted || !isRecord(inserted) || typeof inserted.id !== "string") throw new Error("invalid_eventsub_create");
    if (input.isCurrent && !await input.isCurrent()) {
      await deleteEventSubSubscription(inserted.id, input.appToken, input.clientId, fetcher);
      throw new Error("eventsub_reconcile_superseded");
    }
    retained.add(inserted.id);
    secretVersions.set(inserted.id, secretVersion);
    if (inserted.status === "enabled") createdEnabledTypes.set(inserted.id, expected.type);
    if (inserted.status === "webhook_callback_verification_pending") createdPendingTypes.add(expected.type);
    try {
      await save();
      await input.onCreatePersisted?.(createIntent, inserted.id);
    } catch (error) {
      if (error instanceof Error && error.message === "eventsub_reconcile_superseded") {
        await deleteEventSubSubscription(inserted.id, input.appToken, input.clientId, fetcher);
      }
      throw error;
    }
    created += 1;
  }
  const pendingTypes = new Set(createdPendingTypes);
  for (const item of available) {
    if (item.status !== "webhook_callback_verification_pending") continue;
    const expected = desired.find((candidate) => matching(item, candidate));
    if (expected) pendingTypes.add(expected.type);
  }
  return {
    state: {
      ids: [...retained],
      ...(retainedObserved.size > 0 ? { observedIds: [...retainedObserved] } : {}),
      ...(secretVersions.size > 0 ? { secretVersions: Object.fromEntries(secretVersions) } : {}),
      ...(() => {
        const enabledTypesById: Record<string, string> = {};
        for (const item of available) {
          if (item.status !== "enabled") continue;
          const expected = desired.find((candidate) => matching(item, candidate));
          if (expected) enabledTypesById[item.id] = item.type;
        }
        for (const [id, type] of createdEnabledTypes) enabledTypesById[id] = type;
        return Object.keys(enabledTypesById).length > 0 ? { enabledTypesById } : {};
      })()
    },
    created,
    removed,
    failedTypes,
    pendingTypes: desired.filter((item) => pendingTypes.has(item.type)).map((item) => item.type)
  };
}

export function oauthAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes?: readonly string[];
  forceVerify?: boolean;
}): string {
  const url = new URL(`${TWITCH_ID}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", (input.scopes ?? []).join(" "));
  url.searchParams.set("state", input.state);
  if (input.forceVerify) url.searchParams.set("force_verify", "true");
  return url.toString();
}

export async function exchangeAuthorizationCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  fetcher?: TwitchFetch;
}): Promise<UserToken> {
  const response = await (input.fetcher ?? fetch)(`${TWITCH_ID}/token`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      grant_type: "authorization_code",
      redirect_uri: input.redirectUri
    }),
    signal: AbortSignal.timeout(2_000)
  });
  const body = await responseJson(response, [200]);
  return parseUserToken(body, 0);
}

export async function validateUserToken(accessToken: string, fetcher: TwitchFetch = fetch): Promise<{
  clientId: string;
  userId: string;
  login: string;
  scopes: string[];
  expiresIn: number;
}> {
  const response = await fetcher(`${TWITCH_ID}/validate`, {
    redirect: "manual",
    headers: { Authorization: `OAuth ${accessToken}` },
    signal: AbortSignal.timeout(2_000)
  });
  if (response.status === 401) throw new Error("twitch_token_revoked");
  const body = await responseJson(response, [200]);
  const scopes = body && isRecord(body) && body.scopes == null ? [] : body && isRecord(body) ? body.scopes : null;
  if (!isRecord(body) || typeof body.client_id !== "string" || typeof body.user_id !== "string" ||
      typeof body.login !== "string" || !Array.isArray(scopes) ||
      !scopes.every((scope) => typeof scope === "string") || !Number.isSafeInteger(body.expires_in)) {
    throw new Error("invalid_user_validation");
  }
  return {
    clientId: body.client_id,
    userId: body.user_id,
    login: body.login.toLowerCase(),
    scopes: scopes as string[],
    expiresIn: body.expires_in as number
  };
}

export async function refreshUserToken(input: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  generation: number;
  fetcher?: TwitchFetch;
}): Promise<UserToken> {
  const response = await (input.fetcher ?? fetch)(`${TWITCH_ID}/token`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: "refresh_token",
      refresh_token: input.refreshToken
    }),
    signal: AbortSignal.timeout(2_000)
  });
  if (response.status === 401) throw new Error("twitch_token_revoked");
  if (response.status === 400) {
    let body: unknown;
    try { body = await response.json() as unknown; } catch { throw new Error("twitch_auth_failed"); }
    if (isRecord(body) && body.message === "Invalid refresh token") throw new Error("twitch_token_revoked");
    throw new Error("twitch_auth_failed");
  }
  const body = await responseJson(response, [200]);
  return parseUserToken(body, input.generation + 1, input.refreshToken);
}

export async function sendChatMessage(input: {
  broadcasterId: string;
  senderId: string;
  token: string;
  clientId: string;
  message: string;
  replyParentMessageId?: string;
  fetcher?: TwitchFetch;
  timeoutMs?: number;
}): Promise<ChatSendResult> {
  const timeoutMs = Number.isSafeInteger(input.timeoutMs)
    ? Math.min(2_000, Math.max(1, input.timeoutMs!)) : 2_000;
  try {
    const response = await (input.fetcher ?? fetch)(`${TWITCH_API}/chat/messages`, {
      method: "POST", redirect: "manual",
      headers: {
        "Client-Id": input.clientId,
        Authorization: `Bearer ${input.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        broadcaster_id: input.broadcasterId,
        sender_id: input.senderId,
        message: input.message,
        ...(input.replyParentMessageId ? { reply_parent_message_id: input.replyParentMessageId } : {})
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (response.status !== 200) {
      return { sent: false, status: response.status, dropReason: `http_${response.status}` };
    }
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data) || !isRecord(body.data[0])) {
      return { sent: false, status: response.status, dropReason: "invalid_helix_response" };
    }
    const result = body.data[0];
    if (result.is_sent === true) return { sent: true, status: response.status };
    const drop = isRecord(result.drop_reason) ? result.drop_reason.message : result.drop_reason;
    return { sent: false, status: response.status,
      dropReason: typeof drop === "string" ? drop.slice(0, 200) : "not_sent" };
  } catch {
    return { sent: false, status: 0, dropReason: "send_unknown", unknown: true };
  }
}

function userFilteredPath(path: string, broadcasterId: string, userIds: string[]): string {
  if (!/^[0-9]{1,25}$/u.test(broadcasterId) || userIds.length < 1 || userIds.length > 100 ||
      userIds.some((id) => !/^[0-9]{1,25}$/u.test(id))) throw new TypeError("invalid_user_filter");
  const params = new URLSearchParams({ broadcaster_id: broadcasterId });
  for (const id of userIds) params.append("user_id", id);
  return `${path}?${params}`;
}

async function helixData(path: string, token: string, clientId: string, fetcher: TwitchFetch,
  tokenKind: "app" | "user" = "app"): Promise<unknown[]> {
  const body = await helixJson(path, token, clientId, fetcher, [200], "GET", undefined, tokenKind);
  if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("invalid_helix_response");
  return body.data;
}

export async function deleteEventSubSubscription(id: string, token: string, clientId: string,
  fetcher: TwitchFetch): Promise<boolean> {
  try {
    await helixJson(`/eventsub/subscriptions?id=${encodeURIComponent(id)}`, token, clientId, fetcher, [204], "DELETE");
    return true;
  } catch (error) {
    if (error instanceof Error && error.message === "eventsub_subscription_not_found") return false;
    throw error;
  }
}

async function helixJson(path: string, token: string, clientId: string, fetcher: TwitchFetch,
  statuses: number[], method = "GET", body?: unknown, tokenKind: "app" | "user" = "app"): Promise<unknown> {
  const response = await fetcher(`${TWITCH_API}${path}`, {
    method,
    redirect: "manual",
    headers: {
      "Client-Id": clientId,
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(2_000)
  });
  if (response.status === 401) throw new Error(tokenKind === "user"
    ? "twitch_user_token_rejected" : "twitch_app_token_rejected");
  if (response.type === "opaqueredirect" || !statuses.includes(response.status)) {
    if (response.status === 409 && method === "POST") throw new Error("eventsub_subscription_conflict");
    if (method === "POST" && path === "/eventsub/subscriptions" &&
        response.status >= 400 && response.status < 500) {
      throw new Error(`eventsub_create_rejected_${response.status}`);
    }
    if (response.status === 404 && method === "DELETE" && path.startsWith("/eventsub/subscriptions?")) {
      throw new Error("eventsub_subscription_not_found");
    }
    throw new Error("helix_request_failed");
  }
  if (response.status === 204) return null;
  let value: unknown;
  try { value = await response.json() as unknown; } catch { throw new Error("invalid_helix_json"); }
  return value;
}

async function responseJson(response: Response, statuses: number[]): Promise<unknown> {
  if (response.type === "opaqueredirect" || !statuses.includes(response.status)) throw new Error("twitch_auth_failed");
  try { return await response.json() as unknown; } catch { throw new Error("invalid_twitch_auth_json"); }
}

function parseUserToken(value: unknown, generation: number, previousRefresh?: string): UserToken {
  const scopes = isRecord(value) && value.scope == null ? [] : isRecord(value) ? value.scope : null;
  if (!isRecord(value) || typeof value.access_token !== "string" || !value.access_token ||
      !Number.isSafeInteger(value.expires_in) || (value.expires_in as number) < 1 ||
      (value.refresh_token !== undefined && typeof value.refresh_token !== "string") ||
      !Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) {
    throw new Error("invalid_user_token_response");
  }
  return {
    accessToken: value.access_token,
    refreshToken: typeof value.refresh_token === "string" ? value.refresh_token : previousRefresh ?? "",
    expiresAt: Date.now() + (value.expires_in as number) * 1000,
    scopes: scopes as string[],
    generation
  };
}

export function subscriptionMatches(item: EventSubSubscription, type: string, version: string,
  condition: Record<string, string>, callback: string): boolean {
  const active = item.status === "enabled" || item.status === "webhook_callback_verification_pending";
  return item.type === type && item.version === version && active &&
    item.transport?.method === "webhook" && item.transport.callback === callback &&
    Object.keys(condition).length === Object.keys(item.condition).length &&
    Object.entries(condition).every(([key, value]) => item.condition[key] === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
