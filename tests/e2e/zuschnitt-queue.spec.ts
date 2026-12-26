import { expect, test } from "./fixtures";
import { createStandardAlertDocument } from "../../src/composition-presets";
import {
  call,
  createAlert,
  deliveries,
  eventDetail,
  type EventItem,
  expectSixtySecondPlayback,
  findEvent,
  finishedOk,
  openOverlay,
  playedOnce,
  registerZuschnittHooks,
  sendTest,
  sixtySecondAlert,
  slowSeek,
  waitForStatus
} from "./zuschnitt-helpers";

/* Warteschlangen-Abnahme zum Zuschneiden, in eigener Datei für die CI-Gruppen. Fristen wie im Betrieb, nichts verkürzt. */

registerZuschnittHooks();

test("Queue-Fristen hinter einem Alert mit Startreserve und langsamem Sprung", async ({ page }) => {
  test.setTimeout(420_000);
  // Ohne verbundenes Overlay warten die Ereignisse in der Warteschlange; so erreicht eines ehrlich das Ende seiner
  // 120-s-Frist, während der Vorgänger noch läuft. Wartet von einem früheren Test noch etwas, verfällt es spätestens
  // mit seiner eigenen Frist.
  await expect.poll(async () => {
    const status = await call<{ overlay_socket: { connected: boolean }; queue_size: number }>(page, "GET", "/status");
    return { connected: status.body.overlay_socket.connected, queued: status.body.queue_size };
  }, { timeout: 130_000, intervals: [1_000] }).toEqual({ connected: false, queued: 0 });
  const { recorded, video, alertId } = await sixtySecondAlert(page, false);
  const shortAlert = await createAlert(page, { ...createStandardAlertDocument(),
    layers: createStandardAlertDocument().layers.filter((layer) => layer.type !== "avatar" && layer.type !== "speaking") });
  const t0 = Date.now();
  const leading = await sendTest(page, alertId);
  const expiring = await sendTest(page, shortAlert);
  await page.waitForTimeout(Math.max(0, t0 + 15_000 - Date.now()));
  const delivered = await sendTest(page, shortAlert);
  const [leadingEvent, expiringEvent, deliveredEvent] = await Promise.all(
    [leading, expiring, delivered].map((id) => findEvent(page, id).then((item) => item!)));
  for (const item of [leadingEvent, expiringEvent, deliveredEvent]) expect(item.status).toBe("queued");

  // Nach 70 s kommt das Overlay. Der Vorgänger belegt die Bühne mit Startreserve und langsamem Sprung bis gut
  // 2 min nach dem ersten Ereignis: Das zweite verfällt dabei, das dritte hat noch Frist.
  await page.waitForTimeout(Math.max(0, t0 + 70_000 - Date.now()));
  const seek = slowSeek(recorded.body, 1_200);
  const overlay = await openOverlay(page, { media: { path: video.url, handler: seek.handler } });

  const expired = await waitForStatus(page, expiring, "expired", 60_000);
  const expiredDetail = await eventDetail(page, expired.seq);
  const expiredEntry = expiredDetail.history.at(-1)!;
  expect(expiredEntry).toMatchObject({ status: "expired", reason: "queue_ttl" });
  // Verfallen zur Frist, nicht erst am Ende des Vorgängers.
  expect(expiredEntry.at - expired.received_at).toBeGreaterThanOrEqual(120_000);
  expect(expiredEntry.at - expired.received_at).toBeLessThan(123_000);

  const lead = await playedOnce(overlay, leadingEvent.seq, 75_000);
  expectSixtySecondPlayback(lead, seek.releasedAt(), recorded.durationMs / 1000);
  expect(lead.done!.at).toBeGreaterThan(expiringEvent.received_at + 120_000);
  expect(lead.done!.at).toBeLessThan(deliveredEvent.received_at + 120_000);

  // Das dritte Ereignis wird zugestellt, kurz vor Ablauf seiner Frist, und endet regulär.
  const last = await playedOnce(overlay, deliveredEvent.seq, 15_000);
  expect(last.alert.at - deliveredEvent.received_at).toBeGreaterThan(100_000);
  expect(last.alert.at - deliveredEvent.received_at).toBeLessThan(120_000);
  expect(await deliveries(overlay, expired.seq)).toEqual([]);
  await finishedOk(page, deliveredEvent.seq);
  await finishedOk(page, leadingEvent.seq);
  // Danach ist die Bühne frei und nichts wartet mehr.
  const after = await call<{ queue_size: number }>(page, "GET", "/status");
  expect(after.body.queue_size).toBe(0);
  const open = (await call<{ events: EventItem[] }>(page, "GET", "/events?test=test&limit=100")).body.events
    .filter((item) => ["queued", "playing"].includes(item.status));
  expect(open).toEqual([]);
});
