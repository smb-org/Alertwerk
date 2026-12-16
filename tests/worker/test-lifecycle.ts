import { env, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, vi } from "vitest";

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

// Workerd fires due alarms in real time, in parallel to the test. Every alarm is therefore stored far in the future
// and read back with its requested time: it stays visible to getAlarm() and runDurableObjectAlarm(), but never fires
// by itself. Tests that need the runtime to fire alarms opt in per channel with fireAlarmsNatively().
const PARKED_ALARM_OFFSET_MS = 100 * 365 * 24 * 60 * 60_000;
let nativeAlarmStorages = new WeakSet<DurableObjectStorage>();

beforeAll(async () => {
  await runInDurableObject(env.DIRECTORY.getByName("alarm-parking"), (_instance, state) => {
    const prototype = Object.getPrototypeOf(state.storage) as DurableObjectStorage;
    const { getAlarm, setAlarm } = prototype;
    prototype.setAlarm = function (this: DurableObjectStorage, scheduledTime, options) {
      const offset = nativeAlarmStorages.has(this) ? 0 : PARKED_ALARM_OFFSET_MS;
      return setAlarm.call(this, Number(scheduledTime) + offset, options);
    };
    prototype.getAlarm = async function (this: DurableObjectStorage, options) {
      const at = await getAlarm.call(this, options);
      return at !== null && at >= PARKED_ALARM_OFFSET_MS ? at - PARKED_ALARM_OFFSET_MS : at;
    };
  });
});

/** Lets the runtime fire this channel's alarms, including one already scheduled, until the test cleanup. */
export async function fireAlarmsNatively(channel: object): Promise<void> {
  await runInDurableObject(channel as DurableObjectStub<undefined>, async (_instance, state) => {
    nativeAlarmStorages.add(state.storage);
    const at = await state.storage.getAlarm();
    if (at !== null) await state.storage.setAlarm(at);
  });
}

interface FetchGateStub {
  deferFetchRequestForTest(path: string): Promise<void>;
  waitForFetchRequestForTest(): Promise<void>;
  resumeFetchRequestForTest(): Promise<void>;
}

let resumeRequestTimeouts: (() => void) | null = null;

// Request timeouts run in real time and would abort a held request on a slow machine. Those created while a request is
// held therefore start to run when it is released.
function pauseRequestTimeouts(): void {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let resume!: () => void;
  const resumed = new Promise<void>((resolve) => { resume = resolve; });
  const paused = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    void resumed.then(() => {
      const signal = timeout(ms);
      signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    });
    return controller.signal;
  });
  resumeRequestTimeouts = () => {
    resumeRequestTimeouts = null;
    paused.mockRestore();
    resume();
  };
}

/** Keeps the channel's next request to `path` in flight until release(), no matter how slow the machine is. */
export async function holdFetchRequest(channel: object, path: string):
Promise<{ reached(): Promise<void>; release(): Promise<void> }> {
  const stub = channel as FetchGateStub;
  await stub.deferFetchRequestForTest(path);
  pauseRequestTimeouts();
  return {
    reached: () => stub.waitForFetchRequestForTest(),
    async release() {
      resumeRequestTimeouts?.();
      await stub.resumeFetchRequestForTest();
    }
  };
}

export interface ChannelAlarmStub {
  cancelAndDrainAlarmForTest?(): Promise<void>;
  closeSocketsForTest?(): Promise<void> | void;
  drainBackgroundWorkForTest?(): Promise<void>;
  drainManualOperationsForTest(): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
}

export async function cleanupWorkerTestEnvironment<T extends ChannelAlarmStub>(
  channelStubs: Set<T>, executionContexts: Set<ExecutionContext>, sockets: Set<WebSocket>
): Promise<void> {
  const failures: unknown[] = [];
  const settleWithFakeTimers = async <T>(work: Promise<T>): Promise<T> => {
    if (!vi.isFakeTimers()) return work;
    let settled = false;
    const outcome = work.then(
      (value) => { settled = true; return { ok: true as const, value }; },
      (error: unknown) => { settled = true; return { ok: false as const, error }; }
    );
    let idleTurns = 0;
    let timerPasses = 0;
    while (!settled) {
      await Promise.resolve();
      if (settled) break;
      if (vi.isFakeTimers() && vi.getTimerCount() > 0) {
        await vi.runOnlyPendingTimersAsync();
        timerPasses += 1;
        idleTurns = 0;
        if (timerPasses > 100) throw new Error("fake_timer_cleanup_did_not_settle");
      } else {
        await new Promise<void>((resolve) => realSetTimeout(resolve, 1));
        idleTurns += 1;
        if (idleTurns > 10_000) throw new Error("fake_timer_work_did_not_settle");
      }
    }
    const result = await outcome;
    if (!result.ok) throw result.error;
    return result.value;
  };
  const runForEach = async <T>(items: Iterable<T>, action: (item: T) => Promise<void> | void,
    flushFakeTimers = false): Promise<void> => {
    for (const item of items) {
      try {
        const work = Promise.resolve(action(item));
        await (flushFakeTimers ? settleWithFakeTimers(work) : work);
      } catch (error) { failures.push(error); }
    }
  };
  try {
    await runForEach(channelStubs, (stub) => stub.setAlarmSuppressionForTest(true));
    await runForEach(channelStubs, (stub) => stub.closeSocketsForTest?.());
    await runForEach(sockets, (socket) => {
      if (socket.readyState !== WebSocket.CLOSED) socket.close(1000, "test cleanup");
    });
    await runForEach(channelStubs, (stub) => stub.cancelAndDrainAlarmForTest?.(), true);
    await runForEach(executionContexts, (context) => waitOnExecutionContext(context), true);
    await runForEach(channelStubs, (stub) => stub.drainBackgroundWorkForTest?.(), true);
    await runForEach(channelStubs, (stub) => stub.drainManualOperationsForTest(), true);
    await runForEach(channelStubs, (stub) => stub.drainBackgroundWorkForTest?.(), true);
    await runForEach(channelStubs, (stub) => stub.deleteAlarmForTest(), true);
  } finally {
    await runForEach(channelStubs, (stub) => stub.setAlarmSuppressionForTest(false));
    nativeAlarmStorages = new WeakSet();
    resumeRequestTimeouts?.();
    vi.useRealTimers();
    channelStubs.clear();
    executionContexts.clear();
    sockets.clear();
    vi.unstubAllGlobals();
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "worker_test_cleanup_failed");
}
