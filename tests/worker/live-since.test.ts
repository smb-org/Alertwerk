import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activateChannel, type WorkerEnvironment } from "../../src/index";
import { LIVE_STATE_STALE_MS } from "../../src/directory";
import { liveReportAt, reportLiveState, type LiveReportContext } from "../../src/channel/live-report";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const testEnv = env as unknown as WorkerEnvironment;
const directory = () => env.DIRECTORY.getByName("directory");
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

async function channel() {
  const channelId = uniqueTwitchId();
  await directory().touchUser(channelId, "live_owner");
  await directory().addChannel({ broadcasterId: channelId, login: "live_owner", displayName: "Owner",
    createdBy: channelId });
  return channelId;
}

async function listed(channelId: string) {
  return (await directory().channelsFor(channelId, 0))[0]!.liveSince;
}

describe("live state in the channel list", () => {
  it("shows only a fresh report of an active channel", async () => {
    const channelId = await channel();
    expect(await listed(channelId)).toBeNull();
    await directory().setLiveState(channelId, 1_000, Date.now());
    expect(await listed(channelId)).toBeNull(); // still invited
    await directory().setStatus(channelId, "active");
    expect(await listed(channelId)).toBe(1_000);
    await directory().setLiveState(channelId, 1_000, Date.now() - LIVE_STATE_STALE_MS - 1);
    expect(await listed(channelId)).toBeNull();
    await directory().setLiveState(channelId, 1_000, Date.now());
    await directory().setLiveState(channelId, null, Date.now());
    expect(await listed(channelId)).toBeNull();
  });

  it("ignores invalid reports", async () => {
    const channelId = await channel();
    await directory().setStatus(channelId, "active");
    await directory().setLiveState(channelId, -1, Date.now());
    await directory().setLiveState(channelId, 1.5, Date.now());
    await directory().setLiveState(channelId, 1_000, Number.NaN);
    expect(await listed(channelId)).toBeNull();
  });

  it("reports stream start and end from the alarm tick", async () => {
    const channelId = await channel();
    expect((await activateChannel(testEnv, channelId)).ok).toBe(true);
    const stub = env.CHANNEL.getByName(channelId);
    stubs.add(stub as unknown as ChannelAlarmStub);
    const startedAt = Date.now() - 60_000;
    await runInDurableObject(stub, (instance) => instance.ingest("stream.online", "1", `on-${channelId}`, Date.now(), {
      broadcaster_user_id: channelId, id: "stream-1", type: "live", started_at: new Date(startedAt).toISOString()
    }));
    await runInDurableObject(stub, (instance) => instance.runAlarmForTest());
    expect(await listed(channelId)).toBe(startedAt);
    await runInDurableObject(stub, (instance) => instance.ingest("stream.offline", "1", `off-${channelId}`,
      Date.now(), { broadcaster_user_id: channelId }));
    await runInDurableObject(stub, (instance) => instance.runAlarmForTest());
    expect(await listed(channelId)).toBeNull();
  });

  it("reports changes and heartbeats once and backs off after a failure", async () => {
    const kv = new Map<string, string>([["channel_id", "1234"]]);
    const setLiveState = vi.fn(async () => undefined);
    const startedAt = 500;
    const context: LiveReportContext = {
      readKv: (key) => kv.get(key) ?? null,
      writeKv: (key, value) => { kv.set(key, value); },
      openSessionStartedAt: () => startedAt,
      active: () => true,
      directory: () => ({ setLiveState })
    };
    const state = (live: boolean, fetchedAt: number) =>
      kv.set("channel_state", JSON.stringify({ live, fetched_at: fetchedAt }));

    state(false, 1);
    expect(liveReportAt(context, 10)).toBeNull();
    state(true, 2);
    expect(liveReportAt(context, 10)).toBe(10);
    setLiveState.mockRejectedValueOnce(new Error("unavailable"));
    await reportLiveState(context, 10);
    expect(liveReportAt(context, 10)).toBeGreaterThan(10);
    await reportLiveState(context, 100_000);
    expect(setLiveState).toHaveBeenLastCalledWith("1234", 500, 2);
    expect(liveReportAt(context, 100_000)).toBeNull();
    state(true, 3); // refresh without change: heartbeat
    await reportLiveState(context, 100_000);
    expect(setLiveState).toHaveBeenLastCalledWith("1234", 500, 3);
    state(false, 4);
    await reportLiveState(context, 100_000);
    expect(setLiveState).toHaveBeenLastCalledWith("1234", null, 4);
    state(false, 5);
    expect(liveReportAt(context, 100_000)).toBeNull();
    expect(setLiveState).toHaveBeenCalledTimes(4);
  });
});
