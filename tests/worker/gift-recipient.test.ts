import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { renderSafeChatReply } from "../../src/actions/chat_reply";
import { renderDiscordWebhookTemplate } from "../../src/actions/webhook";
import { parseEvent } from "../../src/events";
import { fixtureFor, giftTestStamp, testFixture } from "../../src/fixtures";
import { resolveScene } from "../../src/shared/compose";
import { GIFT_RECIPIENT_PATH, withoutUnmatchedRecipient } from "../../src/shared/gift-recipient";
import type { AlertDocument } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

const GIFT = "channel.subscription.gift";

function placeholders(patch: Record<string, unknown>) {
  const parsed = parseEvent(GIFT, "1", { ...fixtureFor(GIFT), ...patch });
  if (!parsed.ok) throw new Error(parsed.field);
  return parsed.event.placeholders;
}

const stamp = (state: string, recipient?: Record<string, string>) => ({ alertwerk_gift: { v: 1, state, recipient } });

describe("{recipient}", () => {
  it("names the matched recipient of a single gift, by name or else login", () => {
    expect(placeholders({}).recipient).toBe("Tom");
    expect(placeholders(stamp("matched", { id: "3", login: "tom_tv", name: "" })).recipient).toBe("tom_tv");
  });

  it("says 'jemanden' for a single gift without a matched name", () => {
    for (const patch of [stamp("blocked"), stamp("timeout"), stamp("blocked", { name: "Tom" }), stamp("matched"),
      { alertwerk_gift: undefined }, { alertwerk_gift: { v: 2, state: "matched", recipient: { name: "Tom" } } }]) {
      expect(placeholders(patch).recipient, JSON.stringify(patch)).toBe("jemanden");
    }
  });

  it("stays empty for several gifts and for other events, and leaves {event} alone", () => {
    expect(placeholders({ total: 5 }).recipient).toBe("");
    expect(placeholders({}).event).toBe("verschenkt einen Sub");
    const sub = parseEvent("channel.subscribe", "1", { ...fixtureFor("channel.subscribe"), ...stamp("matched", { name: "Tom" }) });
    expect(sub.ok && sub.event.placeholders.recipient).toBe("");
  });

  it("gives the AI only a matched name", () => {
    const data = { name: "Mara", recipient: "jemanden" };
    expect(withoutUnmatchedRecipient(data, stamp("timeout"))).toEqual({ name: "Mara" });
    expect(withoutUnmatchedRecipient(data, stamp("matched", { name: "Tom" }))).toBe(data);
  });

  it("takes only a trimmed, capped name from test values", () => {
    const name = (value: unknown) => giftTestStamp({ [GIFT_RECIPIENT_PATH]: value }).recipient?.name;
    expect(name("  Kim \n Lee ")).toBe("Kim Lee");
    expect(name("x".repeat(80))).toBe("x".repeat(25));
    expect(name("   ")).toBe("Tom");
    expect(name({ name: "Kim" })).toBe("Tom");
    // Die Fixture mischt den Pfad ein; der Stempel entsteht danach neu.
    const event = testFixture(GIFT, { [GIFT_RECIPIENT_PATH]: "Kim" });
    expect(event.alertwerk_gift).toMatchObject({ recipient: { name: "Kim" } });
  });

  it("shows 'jemanden' in the nameless scene and nothing for several gifts", () => {
    const doc: AlertDocument = {
      v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
      duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
      layers: [{
        id: "main", name: "Haupttext", type: "text", role: "main", x: 0, y: 0, w: 100, h: 20, z: 1, opacity: 1,
        states: ["normal", "neutral"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 }, text: "an {recipient}", font: "Schibsted Grotesk",
        weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center", valign: "middle",
        max_lines: 2, bg: null
      }]
    };
    const text = (recipient: string) => resolveScene(doc, "neutral", { type: GIFT, placeholders: { recipient } })
      .layers.find((layer) => layer.type === "text")?.text;
    expect(text("Tom")).toBe("an jemanden");
    expect(text("")).toBe("an");
  });

  it("is filtered like other viewer text in Discord messages", () => {
    const render = (blocked: boolean, terms: string[]) =>
      renderDiscordWebhookTemplate("Sub an {recipient}", { recipient: "Tom" }, blocked, terms);
    expect(render(false, [])).toBe("Sub an Tom");
    expect(render(true, [])).toBe("Sub an jemanden");
    expect(render(false, ["tom"])).toBe("Sub an jemanden");
    expect(renderDiscordWebhookTemplate("Sub an {recipient}", { recipient: "" }, true, [])).toBe("Sub an");
    const reply = (recipient: string, blocked: boolean, terms: string[]) =>
      renderSafeChatReply("Sub an {recipient}", { recipient }, blocked, terms);
    expect(reply("Tom", false, [])).toBe("Sub an Tom");
    expect(reply("Tom", true, [])).toBe("Sub an jemanden");
    expect(reply("Tom", false, ["tom"])).toBe("Sub an jemanden");
    expect(reply("", true, [])).toBe("Sub an");
  });
});

interface GiftChannel extends ChannelAlarmStub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    opts?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
}

const stubs = new Set<GiftChannel>();
afterEach(async () => { await cleanupWorkerTestEnvironment(stubs, new Set(), new Set()); });

async function setup(name: string): Promise<{ instance: GiftChannel; channelId: string }> {
  const instance = env.CHANNEL.getByName(`gift-recipient-${name}`) as unknown as GiftChannel;
  stubs.add(instance);
  const channelId = uniqueTwitchId();
  await instance.activate(channelId);
  await instance.suppressAlarmsForTest(true);
  return { instance, channelId };
}

describe("the stamp in the channel", () => {
  it("drops a delivered stamp and stamps tests from the test values only", async () => {
    const { instance, channelId } = await setup("ingest");
    const delivered = { ...fixtureFor(GIFT, { broadcasterId: channelId, actorId: "gifter" }),
      alertwerk_gift: { v: 1, state: "matched", recipient: { id: "9", login: "fremd", name: "Fremd" } } };
    const stored = async (messageId: string, options?: unknown) => {
      expect(await instance.ingest(GIFT, "1", messageId, Date.now(), delivered, options)).toBe("accepted");
      const row = (await instance.eventByMessageIdForTest(messageId))!;
      return (JSON.parse(String(row.payload)) as Record<string, unknown>).alertwerk_gift;
    };
    expect(await stored("fixture-gift-live")).toBeUndefined();
    expect(await stored("fixture-gift-test", { isTest: true })).toMatchObject({ recipient: { name: "Tom" } });
    expect(await stored("fixture-gift-own", { isTest: true, fields: { [GIFT_RECIPIENT_PATH]: "Kim" } }))
      .toMatchObject({ state: "matched", recipient: { name: "Kim" } });
  });

  it("uses the own recipient in the rule preview", async () => {
    const { instance } = await setup("preview");
    const preview = async (fields: Record<string, unknown>) => {
      const response = await instance.fetch(new Request("https://channel.internal/rules/preview", { method: "POST",
        headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ fields,
          draft: { event_type: GIFT, name: "Geschenk", enabled: true, priority: 0, conditions: { v: 1, all: [] },
            text_override: "an {recipient}", cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
            choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }] } }) }));
      expect(response.status).toBe(200);
      return (await response.json() as { text: string | null }).text;
    };
    expect(await preview({})).toBe("an Tom");
    expect(await preview({ [GIFT_RECIPIENT_PATH]: "Kim" })).toBe("an Kim");
    expect(await preview({ total: 5, [GIFT_RECIPIENT_PATH]: "Kim" })).toBe("an");
  });
});
