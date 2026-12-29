import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENTSUB_RECONCILE_DELAYS } from "../../src/channel/constants";
import { chatAllowsShow, widgetChatState } from "../../src/channel/widgets/chat-state";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { DirectoryObject } from "../../src/directory";
import { handleRequest } from "../../src/index";
import { widgetKindInfo, type WidgetChatState } from "../../src/shared/widgets";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { addChannel, call, directory, manageChannels, send, sql, testEnv, type Channel, type Json } from "./restore-fixtures";
import { exported, exportOf, importInto, newWidget, stored, widgets } from "./widget-fixtures";

// What a widget says about the chat of its channel, and that it can only be shown while it hears the chat.

manageChannels();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const CHAT = "channel.chat.message";
const HEARS_CHAT = { "chat-sub": CHAT };

const status = (channel: Channel): Promise<Json> => channel.rpc.getEventSubSyncStatus!() as Promise<Json>;
const retry = (channel: Channel): Promise<Json | null> => channel.rpc.eventSubRetryForTest!() as Promise<Json | null>;
const reconcile = (channel: Channel): Promise<Json> => call(channel, "POST", "/subscriptions/reconcile");
const chatOf = async (channel: Channel): Promise<WidgetChatState> => (await widgets(channel))[0]!.chat as WidgetChatState;
const press = async (channel: Channel, action: "show" | "hide"): Promise<[number, Json | null]> => {
  const response = await send(channel, "POST", `/widgets/${String((await widgets(channel))[0]!.id)}/${action}`);
  const text = await response.text();
  return [response.status, text ? JSON.parse(text) as Json : null];
};
const SHOWN = [204, null];
const REFUSED = [409, { error: "chat_unavailable" }];

async function importWidget(channel: Channel): Promise<void> {
  const { status: code, body } = await importInto(channel, { ...await exportOf(channel), widgets: [exported()] });
  expect(code, JSON.stringify(body)).toBe(200);
  await channel.rpc.drainBackgroundWorkForTest!();
}

/** Two other channels take both slots. */
async function occupy(): Promise<Channel[]> {
  const others = [await addChannel(), await addChannel()];
  for (const other of others) expect(await directory().syncChatSlot(other.id, true, 1)).toBe(true);
  return others;
}

/**
 * Twitch confirms every subscription at once, except for the types in `refused`, and knows the owner of the channel. Returns
 * the subscriptions it has.
 */
function stubTwitch(channel: Channel, refused: readonly string[] = []): Json[] {
  const guard = globalThis.fetch;
  const subscriptions: Json[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname === "/oauth2/token") {
      return Response.json({ access_token: "fixture-token", refresh_token: "fixture-refresh-token", expires_in: 3_600 });
    }
    if (pathname === "/oauth2/validate") {
      return Response.json({ client_id: testEnv.TWITCH_CLIENT_ID, user_id: channel.id, login: channel.login,
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3_600 });
    }
    if (pathname !== "/helix/eventsub/subscriptions") return guard(input, init);
    if (init?.method === "DELETE") {
      subscriptions.splice(subscriptions.findIndex(({ id }) => id === searchParams.get("id")), 1);
      return new Response(null, { status: 204 });
    }
    if (init?.method !== "POST") return Response.json({ data: subscriptions });
    const body = JSON.parse(String(init.body)) as Json;
    if (refused.includes(String(body.type))) return Response.json({ message: "refused" }, { status: 403 });
    subscriptions.push({ id: `sub-${String(body.type)}`, status: "enabled", ...body });
    return Response.json({ data: subscriptions.slice(-1) }, { status: 202 });
  });
  return subscriptions;
}

/** Runs the planned attempt when it is due. */
async function attempt(channel: Channel): Promise<void> {
  const at = Math.max(Date.now(), (await retry(channel))!.nextAt as number);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  await channel.rpc.suppressAlarmsForTest!(false);
  await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => (instance as { alarm(): Promise<void> }).alarm());
  await channel.rpc.drainBackgroundWorkForTest!();
  await channel.rpc.suppressAlarmsForTest!(true);
  vi.useRealTimers(); // The session would run out.
}

/** The owner comes back from Twitch. */
async function authorize(channel: Channel): Promise<string> {
  const get = (path: string, cookie: string): Promise<Response> =>
    handleRequest(new Request(`https://alertwerk.test${path}`, { headers: { cookie } }), testEnv);
  const start = await get(`/auth/authorize?c=${channel.id}`, channel.cookie);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const back = await get(`/auth/callback?code=fixture-code&state=${encodeURIComponent(state)}`,
    `${channel.cookie}; ${start.headers.get("set-cookie")!.split(";")[0]!}`);
  expect(back.status).toBe(303);
  return new URL(back.headers.get("location")!).searchParams.get("eventsub")!;
}

describe("state of the chat", () => {
  interface Situation { sync: Json; subscriptions?: Record<string, string>; isRetrying?: boolean; isInactive?: boolean }
  const missing = { chatSlotMissing: true };
  const cases: Array<[string, Situation, WidgetChatState]> = [
    ["a channel that is not active", { sync: { status: "ok" }, subscriptions: HEARS_CHAT, isInactive: true }, "unauthorized"],
    ["a lost authorization", { sync: { status: "reauthorize" }, subscriptions: HEARS_CHAT, isRetrying: true }, "unauthorized"],
    ["no subscriptions in local operation", { sync: { status: "skipped_local" } }, "local"],
    ["local operation with an attempt to come", { sync: { status: "skipped_local" }, isRetrying: true }, "local"],
    ["an active subscription", { sync: { status: "ok" }, subscriptions: HEARS_CHAT }, "ok"],
    ["an active subscription, whatever else failed",
      { sync: { status: "failed", ...missing }, subscriptions: HEARS_CHAT, isRetrying: true }, "ok"],
    ["an attempt to come", { sync: { status: "retrying" }, isRetrying: true }, "pending"],
    ["an attempt to come after one without a slot", { sync: { status: "partial", failedTypes: [CHAT], ...missing }, isRetrying: true },
      "pending"],
    ["no slot at the last attempt", { sync: { status: "failed", failedTypes: [CHAT], ...missing } }, "no_slot"],
    ["no slot and nothing planned", { sync: { status: "partial", failedTypes: [CHAT], ...missing } }, "no_slot"],
    ["given up for another reason", { sync: { status: "failed", failedTypes: [CHAT] } }, "error"],
    ["never confirmed by Twitch", { sync: { status: "partial", pendingTypes: [CHAT] } }, "error"],
    ["a subscription for something else", { sync: { status: "ok" }, subscriptions: { "follow-sub": "channel.follow" } }, "error"],
    ["nothing known", { sync: { status: "unknown" } }, "error"]
  ];
  for (const [what, { sync, subscriptions = {}, isRetrying = false, isInactive = false }, chat] of cases) {
    it(`is ${chat} for ${what}`, async () => {
      const channel = await addChannel();
      await newWidget(channel);
      await channel.rpc.drainBackgroundWorkForTest!();
      await channel.rpc.setEventSubState!({ ids: Object.keys(subscriptions), enabledTypesById: subscriptions });
      if (isRetrying) await channel.rpc.setEventSubRetryForTest!(1, 60_000);
      else await sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
      await channel.rpc.setEventSubSyncStatus!(sync);
      if (isInactive) await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('channel_active', 'false')");

      expect(await chatOf(channel)).toBe(chat);
      const mayShow = chat === "ok" || chat === "local";
      expect(await press(channel, "show")).toEqual(mayShow ? SHOWN : REFUSED);
      expect((await stored(channel)).widget_live).toHaveLength(mayShow ? 1 : 0);
      // One that is shown already can always be hidden.
      await sql(channel, "INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at) SELECT id, 1, ?, 1 FROM widget",
        Date.now() + 60_000);
      expect(await press(channel, "hide")).toEqual(SHOWN);
      expect((await stored(channel)).widget_live).toEqual([]);
    });
  }

  it("is not_needed for a kind that does not read the chat, even without an authorization", async () => {
    const channel = await addChannel();
    await newWidget(channel);
    await channel.rpc.setEventSubSyncStatus!({ status: "reauthorize" });
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const ctx = (instance as { widgetContext(): WidgetContext }).widgetContext();
      expect(widgetChatState(ctx, "hot_words")).toBe("unauthorized");
      expect(widgetChatState(ctx, "fixture")).toBe("not_needed");
      const needsChat = vi.spyOn(widgetKindInfo("hot_words")!, "needsChat", "get").mockReturnValue(false);
      expect(widgetChatState(ctx, "hot_words")).toBe("not_needed");
      needsChat.mockRestore();
    });
  });

  it("allows showing without a chat, with one, and locally", () => {
    const states: WidgetChatState[] = ["not_needed", "unauthorized", "local", "ok", "pending", "no_slot", "error"];
    expect(states.filter(chatAllowsShow)).toEqual(["not_needed", "local", "ok"]);
  });

  it("is already pending in the answer to the creation", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    expect(widget.chat).toBe("pending");
    expect(await widgets(channel)).toEqual([widget]);
  });
});

describe("without a free slot", () => {
  it("waits, gives up, and tries again only when asked to", async () => {
    const channel = await addChannel();
    const [other] = await occupy();
    stubTwitch(channel);
    await importWidget(channel);
    for (let done = 0; done < EVENTSUB_RECONCILE_DELAYS.length; done += 1) {
      expect(await chatOf(channel)).toBe("pending");
      expect(await press(channel, "show")).toEqual(REFUSED);
      await attempt(channel);
    }
    expect(await retry(channel)).toBeNull();
    expect(await status(channel)).toMatchObject({ status: "failed", failedTypes: [CHAT], chatSlotMissing: true });
    expect(await chatOf(channel)).toBe("no_slot");
    expect(await press(channel, "show")).toEqual(REFUSED);
    expect(await press(channel, "hide")).toEqual(SHOWN);

    expect(await directory().syncChatSlot(other!.id, false, 2)).toBe(true);
    expect(await directory().chatSlotState(channel.id)).toBe("available");
    expect(await chatOf(channel)).toBe("no_slot");
    expect(await press(channel, "show")).toEqual(REFUSED);

    expect(await reconcile(channel)).toMatchObject({ ok: true, failedTypes: [] });
    expect(await status(channel)).not.toHaveProperty("chatSlotMissing");
    expect(await chatOf(channel)).toBe("ok");
    expect(await press(channel, "show")).toEqual(SHOWN);
  });
});

describe("a missing slot is noted", () => {
  /** A widget that came without a slot, and the last attempt for it is due. */
  async function withLastAttempt(): Promise<Channel> {
    const channel = await addChannel();
    stubTwitch(channel);
    await importWidget(channel);
    await channel.rpc.setEventSubRetryForTest!(EVENTSUB_RECONCILE_DELAYS.length - 1, 0);
    return channel;
  }
  const refuseSlot = (): void => { vi.spyOn(DirectoryObject.prototype, "syncChatSlot").mockReturnValue(false); };

  for (const [what, attempts, sync, chat] of [["another attempt follows", 0, "retrying", "pending"],
    ["it was the last attempt", EVENTSUB_RECONCILE_DELAYS.length, "failed", "no_slot"]] as const) {
    it(`by a local reconciliation when ${what}`, async () => {
      const channel = await addChannel();
      await occupy();
      await importWidget(channel);
      await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
        const object = instance as { env: Json };
        object.env = { ...object.env, PUBLIC_BASE_URL: "http://localhost" };
      });
      await channel.rpc.setEventSubRetryForTest!(attempts, 0);
      await attempt(channel);
      expect(await status(channel)).toEqual({ status: sync, updatedAt: expect.any(Number), chatSlotMissing: true });
      expect(await chatOf(channel)).toBe(chat);
    });
  }

  it("by the last attempt when the directory takes the slot away meanwhile", async () => {
    const channel = await withLastAttempt();
    expect(await directory().syncChatSlot(channel.id, true, 1)).toBe(true);
    refuseSlot();
    await attempt(channel);
    expect(await status(channel)).toMatchObject({ status: "failed", failedTypes: [CHAT], chatSlotMissing: true });
    // The subscription was created before, and it is what counts.
    expect(await chatOf(channel)).toBe("ok");
  });

  for (const [what, run, answer] of [["the reconciliation by hand", reconcile, { ok: true }],
    ["the return from Twitch", authorize, "partial"]] as const) {
    it(`by ${what}, without a free slot and when the directory takes it away`, async () => {
      const channel = await addChannel();
      const [other] = await occupy();
      stubTwitch(channel);
      await importWidget(channel);
      const result = await run(channel);
      if (typeof answer === "string") expect(result).toBe(answer);
      else expect(result).toMatchObject(answer);
      expect(await status(channel)).toMatchObject({ status: "partial", chatSlotMissing: true });
      expect((await status(channel)).failedTypes).toContain(CHAT);
      expect(await chatOf(channel)).toBe("pending");

      expect(await directory().syncChatSlot(other!.id, false, 2)).toBe(true);
      expect(await directory().syncChatSlot(channel.id, true, 1)).toBe(true);
      refuseSlot();
      await run(channel);
      expect(await status(channel)).toMatchObject({ status: "partial", failedTypes: [CHAT], chatSlotMissing: true });
    });

    it(`but not by ${what} when the slot is only reserved`, async () => {
      const channel = await addChannel();
      stubTwitch(channel);
      await importWidget(channel);
      expect(await directory().reserveChatSlot(channel.id, crypto.randomUUID())).toBe(true);
      await run(channel);
      expect(await status(channel)).toMatchObject({ status: "partial" });
      expect((await status(channel)).failedTypes).toContain(CHAT);
      expect(await status(channel)).not.toHaveProperty("chatSlotMissing");
      expect(await chatOf(channel)).toBe("pending");
    });
  }

  it("but not by the last attempt when the slot is only reserved", async () => {
    const channel = await withLastAttempt();
    expect(await directory().reserveChatSlot(channel.id, crypto.randomUUID())).toBe(true);
    await attempt(channel);
    expect(await status(channel)).toMatchObject({ status: "failed", failedTypes: [CHAT] });
    expect(await status(channel)).not.toHaveProperty("chatSlotMissing");
    expect(await chatOf(channel)).toBe("error");
  });

  it("but not when something else failed", async () => {
    const channel = await withLastAttempt();
    const twitch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      init?.method === "POST" && String(input).endsWith("/eventsub/subscriptions")
        ? Promise.resolve(new Response(null, { status: 503 })) : twitch(input, init));
    await attempt(channel);
    expect(await status(channel)).toMatchObject({ status: "failed", failedTypes: expect.arrayContaining([CHAT]) });
    expect(await status(channel)).not.toHaveProperty("chatSlotMissing");
    expect(await chatOf(channel)).toBe("error");
  });
});

describe("removed messages", () => {
  const REMOVED = ["channel.chat.message_delete", "channel.chat.clear_user_messages"];
  const chatTypes = (subscriptions: Json[]): string[] =>
    subscriptions.map(({ type }) => String(type)).filter((type) => type === CHAT || REMOVED.includes(type));

  for (const [what, run] of [["the alarm", attempt], ["the reconciliation by hand", reconcile]] as const) {
    it(`are subscribed to by ${what} with the chat, and given up with its slot`, async () => {
      const channel = await addChannel();
      const subscriptions = stubTwitch(channel);
      await importWidget(channel);
      await run(channel);
      expect(chatTypes(subscriptions)).toEqual([CHAT, ...REMOVED]);
      expect(subscriptions.filter(({ type }) => REMOVED.includes(String(type))).map(({ version, condition }) => [version, condition]))
        .toEqual(REMOVED.map(() => ["1", { broadcaster_user_id: channel.id, user_id: channel.id }]));

      expect(await directory().releaseChatSlot(channel.id)).toBe(true);
      await occupy();
      await channel.rpc.setEventSubRetryForTest!(0, 0);
      await run(channel);
      expect(chatTypes(subscriptions)).toEqual([]);
      expect(await status(channel)).toMatchObject({ chatSlotMissing: true });
      expect(new Set((await status(channel)).failedTypes as string[])).toEqual(new Set([CHAT]));
    });
  }

  for (const refused of REMOVED) {
    it(`leave the chat alone if only ${refused} fails, and are given up in the end`, async () => {
      const channel = await addChannel();
      const subscriptions = stubTwitch(channel, [refused]);
      await importWidget(channel);
      const expectChat = async (): Promise<void> => {
        expect(await chatOf(channel)).toBe("ok");
        expect(await press(channel, "show")).toEqual(SHOWN);
        expect(await directory().chatSlotCommitted(channel.id)).toBe(true);
        expect((await directory().allChannels()).find(({ channelId }) => channelId === channel.id)!.status).toBe("active");
      };
      for (let done = 0; done < EVENTSUB_RECONCILE_DELAYS.length; done += 1) {
        await attempt(channel);
        await expectChat();
      }
      expect(chatTypes(subscriptions)).toEqual([CHAT, ...REMOVED.filter((type) => type !== refused)]);
      expect(await retry(channel)).toBeNull();
      expect(await status(channel)).toMatchObject({ status: "failed", failedTypes: [refused] });
      expect(await status(channel)).not.toHaveProperty("chatSlotMissing");
      expect(await reconcile(channel)).toMatchObject({ ok: true, failedTypes: [refused] });
      await expectChat();
    });

    it(`are subscribed to again if Twitch ends ${refused}, and the chat goes on`, async () => {
      const channel = await addChannel();
      stubTwitch(channel);
      await importWidget(channel);
      await attempt(channel);
      expect(await retry(channel)).toBeNull();
      const condition = { broadcaster_user_id: channel.id, user_id: channel.id };
      expect(await channel.rpc.onRevocation!(refused, "1", condition, "notification_failures_exceeded", `sub-${refused}`)).toBe("handled");
      expect(await retry(channel)).toMatchObject({ reason: "notification_failures_exceeded" });
      expect(await chatOf(channel)).toBe("ok");
    });
  }
});
