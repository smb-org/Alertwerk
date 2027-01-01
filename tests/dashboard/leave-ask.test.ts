import { describe, expect, it, vi } from "vitest";
import { createLeaveAsk } from "../../src/dashboard/shell/leave-ask";
import type { SaveResult } from "../../src/dashboard/shell/live-ask";

const request = (destination: string) => ({ destination, proceed: vi.fn() });
/** Ein „Speichern“, dessen Ausgang der Test bestimmt. */
function pending() {
  let finish!: (result: SaveResult) => void;
  const save = vi.fn(() => new Promise<SaveResult>((resolve) => { finish = resolve; }));
  return { save, finish: (result: SaveResult) => { finish(result); } };
}
const settle = () => new Promise((done) => { setTimeout(done, 5); });

describe("Ausstehender Wechsel", () => {
  it("merkt sich eine Frage, und das letzte Ziel gilt", () => {
    const leave = createLeaveAsk();
    const [first, last] = [request("Regeln"), request("Widgets")];
    const seen = vi.fn();
    leave.subscribe(seen);
    leave.ask(first);
    leave.ask(last);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(leave.get().request).toBe(last);
    leave.proceed();
    leave.proceed();
    expect(first.proceed).not.toHaveBeenCalled();
    expect(last.proceed).toHaveBeenCalledTimes(1);
    expect(leave.get().request).toBeNull();
  });

  it("wechselt erst nach „gespeichert“", async () => {
    const leave = createLeaveAsk();
    const wanted = request("Regeln");
    const { save, finish } = pending();
    leave.ask(wanted);
    void leave.saveAndProceed(save);
    void leave.saveAndProceed(save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(leave.get().isSaving).toBe(true);
    expect(wanted.proceed).not.toHaveBeenCalled();
    finish("saved");
    await settle();
    expect(wanted.proceed).toHaveBeenCalledTimes(1);
    expect(leave.get()).toEqual({ request: null, isSaving: false });
  });

  it.each(["cancelled", "failed"] as const)("bleibt nach „%s“", async (result) => {
    const leave = createLeaveAsk();
    const wanted = request("Regeln");
    const { save, finish } = pending();
    leave.ask(wanted);
    void leave.saveAndProceed(save);
    finish(result);
    await settle();
    expect(wanted.proceed).not.toHaveBeenCalled();
    expect(leave.get()).toEqual({ request: null, isSaving: false });
  });

  it("führt nach dem Speichern zum zuletzt verlangten Ziel", async () => {
    const leave = createLeaveAsk();
    const [first, last] = [request("Regeln"), request("Widgets")];
    const { save, finish } = pending();
    leave.ask(first);
    void leave.saveAndProceed(save);
    leave.ask(last);
    finish("saved");
    await settle();
    expect(first.proceed).not.toHaveBeenCalled();
    expect(last.proceed).toHaveBeenCalledTimes(1);
  });

  it("wechselt nach einem Abbruch auch nicht mehr, wenn das Speichern gelingt", async () => {
    const leave = createLeaveAsk();
    const [first, later] = [request("Regeln"), request("Widgets")];
    const { save, finish } = pending();
    leave.ask(first);
    void leave.saveAndProceed(save);
    leave.cancel();
    leave.ask(later);
    finish("saved");
    await settle();
    expect(first.proceed).not.toHaveBeenCalled();
    expect(later.proceed).not.toHaveBeenCalled();
    expect(leave.get().request).toBe(later);
  });
});
