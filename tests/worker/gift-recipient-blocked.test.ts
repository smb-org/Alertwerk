import { describe, expect, it, vi } from "vitest";
import { GIFT_RECIPIENT_PATH } from "../../src/shared/gift-recipient";
import { buildEnvelope } from "../../src/topfi";
import { eventOf, GIFT, giftChannel, hints, later, sendGift, settle, shown, stampOf, tell, TEXT, TOM, written } from "./gift-fixtures";
import { call, manageChannels, openOverlay, send, sql, type Channel, type Json } from "./restore-fixtures";

// The name of a blocked recipient, or of a gift by a blocked person, is not even stored.

manageChannels();

const block = {
  list: (channel: Channel, id: string): Promise<unknown> => channel.rpc.setBlocklistedUserForTest!(id, true),
  terms: (channel: Channel, ...terms: string[]): Promise<unknown> => channel.rpc.setBlockTermsForTest!(terms)
};
/** Nothing of the recipient anywhere in the database of the channel. */
async function expectNoTrace(channel: Channel): Promise<void> {
  const rows = [...await sql(channel, "SELECT payload, plan, render, trace FROM event"), ...await sql(channel, "SELECT * FROM kv")];
  expect(JSON.stringify(rows)).not.toMatch(/\bTom\b|tom_tv/u);
}
const WAYS: Array<[string, (channel: Channel) => Promise<unknown>]> = [
  ["on the list", (channel) => block.list(channel, TOM.id)],
  ["with a term in the login", (channel) => block.terms(channel, "tom_tv")],
  ["with a term in the display name", (channel) => block.terms(channel, "tom")]
];

describe("a blocked recipient", () => {
  it.each(WAYS)("%s stays unnamed in both orders", async (_way, blockTom) => {
    const { channel } = await giftChannel();
    await blockTom(channel);
    await sendGift(channel, "g1");
    await tell(channel, "n1", TOM);
    expect(await stampOf(channel, "g1")).toEqual({ v: 1, state: "blocked" });
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:jemanden");
    later(11_000);
    await tell(channel, "n2", TOM);
    expect((await hints(channel))!.hints).toMatchObject([{ recipient: null }]);
    await sendGift(channel, "g2");
    expect(await stampOf(channel, "g2")).toEqual({ v: 1, state: "blocked" });
    expect(await shown(channel, "g2")).toBe("queued:jemanden");
    expect(JSON.stringify(await sql(channel, "SELECT payload, plan, render, trace FROM event"))).not.toMatch(/\bTom\b|tom_tv/u);
  });

  it("counts a block between notice and gift", async () => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM);
    await block.list(channel, TOM.id);
    await sendGift(channel, "g1");
    expect(await stampOf(channel, "g1")).toEqual({ v: 1, state: "blocked" });
    await expectNoTrace(channel);
  });

  it("still uses the notice up, so the next gift does not get it", async () => {
    const { channel } = await giftChannel();
    await block.list(channel, TOM.id);
    await sendGift(channel, "g1");
    await tell(channel, "n1", TOM);
    await sendGift(channel, "g2");
    expect(await stampOf(channel, "g2")).toBeUndefined();
  });

  it("is 'jemanden' in the overlay", async () => {
    const { channel } = await giftChannel(TEXT);
    const { messages } = await openOverlay(channel);
    await block.list(channel, TOM.id);
    await sendGift(channel, "g1");
    await tell(channel, "n1", TOM);
    await settle(channel);
    await channel.rpc.processQueuedAlertForTest!(Date.now());
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const played = JSON.stringify(messages.find((message) => message.t === "alert"));
    expect(played).toContain("Mara verschenkt einen Sub an jemanden");
    expect(played).not.toContain("Tom");
  });
});

describe("a blocked giver", () => {
  it("leaves no name, whatever comes first", async () => {
    const { channel } = await giftChannel();
    await block.list(channel, "21");
    const before = await written(channel);
    await tell(channel, "n1", TOM);
    expect(await written(channel)).toBe(before);
    await sendGift(channel, "g1");
    await tell(channel, "n2", TOM);
    expect(await shown(channel, "g1")).toBe("queued:jemanden");
    await expectNoTrace(channel);
  });

  it("does not get a name from a notice that came before the block", async () => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM);
    await block.list(channel, "21");
    await sendGift(channel, "g1");
    expect(await stampOf(channel, "g1")).toBeUndefined();
  });
});

describe("tests and the preview", () => {
  const test = (channel: Channel, id: string, name = "Tom"): Promise<unknown> =>
    sendGift(channel, id, {}, {}, { isTest: true, fields: { [GIFT_RECIPIENT_PATH]: name } });

  it.each(["Tom", "Mara"])("give no name when %s is blocked", async (term) => {
    const { channel } = await giftChannel();
    await test(channel, "free");
    expect(await stampOf(channel, "free")).toMatchObject({ state: "matched", recipient: { name: "Tom" } });
    await block.terms(channel, term);
    await test(channel, "blocked");
    expect(await stampOf(channel, "blocked")).toEqual({ v: 1, state: "blocked" });
    expect(await shown(channel, "blocked")).toBe("queued:jemanden");
    const { events } = await call(channel, "GET", "/events") as { events: Json[] };
    const detail = await call(channel, "GET", `/events/${String(events[0]!.seq)}`);
    expect(JSON.stringify(detail.event)).not.toMatch(/\bTom\b/u);
  });

  it("show 'jemanden' in the preview of a rule", async () => {
    const { channel, rule } = await giftChannel();
    const text = async (): Promise<unknown> => (await call(channel, "POST", `/rules/${String(rule.id)}/preview`,
      { fields: { [GIFT_RECIPIENT_PATH]: "Kim" } })).text;
    expect(await text()).toContain("an Kim");
    await block.terms(channel, "kim");
    expect(await text()).toContain("an jemanden");
  });
});

describe("playing a gift again", () => {
  const replay = async (channel: Channel, id: string): Promise<unknown> => {
    const response = await send(channel, "POST", `/events/${String((await eventOf(channel, id)).seq)}/replay`);
    return response.status === 202 ? "ok" : (await response.json() as Json).error;
  };

  it.each(WAYS)("is refused when the recipient is blocked by now, %s", async (_way, blockTom) => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM);
    await sendGift(channel, "g1");
    await sendGift(channel, "g2", { tier: "2000" });
    await sendGift(channel, "five", {}, { total: 5 }, { isTest: true, fields: { [GIFT_RECIPIENT_PATH]: "Tom" } });
    for (const id of ["g1", "g2", "five"]) await channel.rpc.setStoredSceneForTest!(id, { canvas: { w: 1920, h: 1080 }, layers: [] });
    expect(await replay(channel, "g1")).toBe("ok");
    await blockTom(channel);
    expect(await replay(channel, "g1")).toBe("replay_blocked");
    // Those show no name.
    expect(await replay(channel, "g2")).toBe("ok");
    expect(await replay(channel, "five")).toBe("ok");
  });
});

it("keeps the recipient out of what Topfi gets", async () => {
  const { channel } = await giftChannel();
  await tell(channel, "n1", TOM);
  await sendGift(channel, "g1");
  const { payload } = await eventOf(channel, "g1");
  expect(payload.alertwerk_gift).toMatchObject({ recipient: TOM });
  const built = buildEnvelope({ id: "aw_fixture", type: GIFT, occurredAt: Date.now(), payload });
  expect(built!.envelope.event).toMatchObject({ user_name: "Mara", total: 1 });
  expect(built!.body).not.toMatch(/alertwerk_|Tom|tom_tv/u);
});
