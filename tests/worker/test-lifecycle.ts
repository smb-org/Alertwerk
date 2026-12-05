import { waitOnExecutionContext } from "cloudflare:test";
import { vi } from "vitest";

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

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
    vi.useRealTimers();
    channelStubs.clear();
    executionContexts.clear();
    sockets.clear();
    vi.unstubAllGlobals();
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "worker_test_cleanup_failed");
}
