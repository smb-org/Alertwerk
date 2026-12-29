import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPS, cleanupDeliveryTests, MAIN, setup } from "./delivery-fixtures";
import { putBack } from "./put-back";

// A deploy closes all sockets. The open page connects again, still knows the `delivery_id` and runs the script of
// before. The rows are written as the version before leaves them: `render` names no scenes, the socket has none.

afterEach(cleanupDeliveryTests);

async function deployed() {
  const test = await setup({ overlays: [MAIN] });
  const sql = (statement: string, ...values: Array<string | number>): Promise<void> =>
    runInDurableObject(test.stub, (_instance, state) => { state.storage.sql.exec(statement, ...values); });
  /** One alert is on the page, sent by the version before, and one event waits. */
  const running = async () => {
    const before = await test.connect();
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(before);
    await sql("UPDATE event SET render = json_remove(render, '$.overlays') WHERE message_id = 'current'");
    expect(await test.row("current")).toMatchObject({ status: "playing", phase: "sent", started_seen: 0 });
    expect(await test.render("current")).not.toHaveProperty("overlays");
    return { before, alert: before.alerts()[0]! };
  };
  /** One real alarm tick. */
  const tick = async (): Promise<void> => {
    await test.instance.setAlarmSuppressionForTest(false);
    await runInDurableObject(test.stub, async (_instance, state) => state.storage.setAlarm(Date.now() + 60_000));
    expect(await runDurableObjectAlarm(test.stub)).toBe(true);
    await test.instance.drainBackgroundWorkForTest();
  };
  return { ...test, sql, running, tick };
}

describe("Deploy mitten im Alert", () => {
  it("laufender Alert über einen Deploy: started und done beenden ihn, nichts wird neu gesendet", async () => {
    const test = await deployed();
    const { before, alert } = await test.running();
    const sent = await test.row("current");
    await test.close(before);
    const after = await test.connect();
    await test.expectTaken(after);
    expect(await test.row("current")).toEqual(sent);

    await test.report(after, "started", alert);
    await test.report(after, "done", alert);
    expect(await test.row("current")).toMatchObject({ status: "done", phase: null, deadline_at: null,
      delivery_id: alert.delivery_id });
    expect(after.packets).toEqual([]);
    await test.expectFree(after);
    expect(after.packets).toHaveLength(1);
  });

  it.each([
    [false, "expired", "stage_ack_timeout"], [true, "failed", "playback_deadline"]
  ] as const)("… und die Seite meldet sich nicht mehr (started: %s): endet an der Frist", async (started, status, reason) => {
    const test = await deployed();
    const { before, alert } = await test.running();
    if (started) await test.report(before, "started", alert);
    await test.close(before);
    const after = await test.connect();
    await test.expectTaken(after);
    await test.passDeadline();
    expect(await test.row("current")).toMatchObject({ status, phase: null, deadline_at: null });
    expect(await test.render("current")).toMatchObject({ reason });
    await test.expectFree(after);
    expect(after.packets).toHaveLength(1);
  });

  it.each([
    ["done mit stopped", "failed", "stage_error"], ["ohne Antwort", "expired", "stage_ack_timeout"]
  ] as const)("Alert im Anhalten, %s: %s, nie zurück in die Warteschlange", async (answer, status, reason) => {
    const test = await deployed();
    const { before, alert } = await test.running();
    await test.sql("UPDATE event SET phase = 'stopping' WHERE message_id = 'current'");
    await test.close(before);
    const after = await test.connect();
    await test.expectTaken(after);
    expect(await test.row("current")).toMatchObject({ status: "playing", phase: "stopping" });

    if (answer === "done mit stopped") await test.report(after, "done", alert, "stopped");
    else await test.passDeadline();
    expect(await test.row("current")).toMatchObject({ status, phase: null, deadline_at: null,
      delivery_id: alert.delivery_id });
    expect(await test.render("current")).toMatchObject({ reason });
    await test.expectFree(after);
    expect(after.packets).toHaveLength(1);
  });

  it.each([
    ["ohne caps", null], ["mit caps", CAPS]
  ] as const)("Seite von vor dem Deploy %s: Schnitt und voice_order nur mit Fähigkeit", async (_name, caps) => {
    const test = await setup({ ordered: true, overlays: [MAIN] });
    const page = await test.connect("main", caps ? [...caps] : null);
    await test.enqueue("old-page");
    await test.deliver(page);
    const { scene } = page.alerts()[0]!;
    const video = JSON.stringify(scene.layers.find((layer) => layer.id === "clip"));
    expect(video.includes("\"start_ms\":2000")).toBe(caps !== null);
    expect("voice_order" in scene).toBe(caps !== null);
    expect((await test.render("old-page")).overlays).toEqual({ main: "sent" });
  });
});

describe("Zeilen, die die Version davor hinterlässt", () => {
  it.each(["mit offener Seite", "ohne offene Seite"])(
    "lässt ein schon einmal gesendetes Ereignis in der Warteschlange verfallen, %s", async (page) => {
      const test = await deployed();
      const { before, alert } = await test.running();
      await putBack(test.stub, "current", { sentBefore: true });
      await test.close(before);
      const after = page === "mit offener Seite" ? await test.connect() : null;
      if (after) {
        const queued = await test.row("current");
        await test.report(after, "started", alert);
        await test.report(after, "done", alert);
        await test.settle(after);
        expect(await test.row("current")).toEqual(queued);
        expect(after.socket.readyState).toBe(WebSocket.OPEN);
      }

      await test.tick();
      expect(await test.row("current")).toMatchObject({ status: "expired", phase: null, deadline_at: null,
        delivery_id: null });
      expect(await test.render("current")).toMatchObject({ reason: "stage_ack_timeout" });
      if (!after) {
        expect(await test.row("next")).toMatchObject({ status: "queued" });
        return;
      }
      // The waiting one plays in the same tick.
      const next = await test.row("next");
      expect(next).toMatchObject({ status: "playing", phase: "sent" });
      await vi.waitFor(() => expect(after.alerts()).toHaveLength(1));
      expect(after.alerts()[0]!.id).toBe(String(next.seq));
    });

  it("spielt ein in der Vorbereitung zurückgelegtes Ereignis", async () => {
    const test = await deployed();
    const { before, alert } = await test.running();
    await putBack(test.stub, "current", { sentBefore: false });
    await test.close(before);
    const after = await test.connect();

    await test.tick();
    expect(await test.row("current")).toMatchObject({ status: "playing", phase: "sent" });
    await vi.waitFor(() => expect(after.alerts()).toHaveLength(1));
    expect(after.alerts()[0]!.id).toBe(alert.id);
    expect(after.alerts()[0]!.delivery_id).not.toBe(alert.delivery_id);
  });

  it("gibt eine gehaltene Zeile an der Frist frei und ändert sonst nichts", async () => {
    const test = await deployed();
    const { before } = await test.running();
    await test.sql(`UPDATE event SET status = 'done', phase = NULL, deadline_at = ?,
      render = json_set(render, '$.reason', 'ok') WHERE message_id = 'current'`, Date.now() - 1);
    await test.close(before);
    const after = await test.connect();
    const held = await test.row("current");
    const render = await test.render("current");

    await test.instance.advanceDueTransitionsForTest(Date.now());
    expect(await test.row("current")).toEqual({ ...held, deadline_at: null, render: expect.any(String) as string });
    expect(await test.render("current")).toEqual(render);
    await test.expectFree(after);
  });
});
