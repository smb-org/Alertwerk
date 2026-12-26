import { afterEach, describe, expect, it, vi } from "vitest";
import { reportTest, testOutcome, TEST_WAIT_MS } from "../../src/dashboard/live/test-result";
import { clearToast, getToastSnapshot, toast } from "../../src/dashboard/shell/toast";

describe("testOutcome", () => {
  it("claims the arrival only for a delivery the overlay finished", () => {
    expect(testOutcome({ status: "done", delivery_id: "d" })).toBe("Im Overlay angekommen.");
    expect(testOutcome({ status: "done", delivery_id: null })).toBe("Kein Alert ausgelöst.");
    expect(testOutcome({ status: "ignored" })).toBe("Kein Alert ausgelöst.");
    expect(testOutcome({ status: "queued" }, false)).toBe("Kein Overlay verbunden.");
  });

  it("says nothing while the event waits or plays", () => {
    for (const status of ["pending_eval", "playing", "delegating"]) expect(testOutcome({ status, delivery_id: "d" })).toBeNull();
    expect(testOutcome({ status: "queued" }, true)).toBeNull();
    expect(testOutcome({ status: "queued" })).toBeNull();
  });
});

describe("reportTest", () => {
  afterEach(() => { clearToast(); vi.useRealTimers(); vi.unstubAllGlobals(); });
  const answer = (events: unknown[]) => vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    Response.json(url.endsWith("/status") ? { overlay_socket: { connected: false } } : { events })));
  async function report(wait: number): Promise<unknown> {
    vi.useFakeTimers();
    const done = reportTest("kanal", { accepted: true, message_id: "test-a" });
    await vi.advanceTimersByTimeAsync(wait);
    await done;
    return getToastSnapshot()?.content;
  }

  it("reports a missing overlay for a waiting event", async () => {
    answer([{ message_id: "test-a", status: "queued" }]);
    expect(await report(1_000)).toBe("Kein Overlay verbunden.");
  });

  it("gives up after a fixed time", async () => {
    answer([]);
    expect(await report(TEST_WAIT_MS)).toBe("Noch keine Rückmeldung.");
  });

  it("leaves a message with „Rückgängig“ standing", async () => {
    answer([{ message_id: "test-a", status: "ignored" }]);
    vi.useFakeTimers();
    const done = reportTest("kanal", { accepted: true, message_id: "test-a" });
    toast.action("Regel gelöscht.");
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(getToastSnapshot()?.content).toBe("Regel gelöscht.");
  });
});
