import { vi } from "vitest";

type LiveAskModule = typeof import("../../src/dashboard/shell/live-ask");

/** Für `vi.mock`: `confirmLive` ist ein Mock, auch für „Speichern“ in der Kopfleiste. */
export function mockLiveAsk(actual: LiveAskModule): LiveAskModule {
  const confirmLive = vi.fn<LiveAskModule["confirmLive"]>(() => true);
  return { ...actual, confirmLive, saveWithLiveAsk: async (save, note) => {
    if (!(await (note === undefined ? confirmLive("save") : confirmLive("save", note)))) return "cancelled";
    try { await save(true); } catch { return "failed"; }
    return "saved";
  } };
}
