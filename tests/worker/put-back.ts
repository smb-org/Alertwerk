import { runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";

/**
 * Puts a sent alert back into the queue: the row becomes what a change of the page during preparation leaves behind,
 * the rest of `render` stays. With `sentBefore` the row counts one delivery, as the version before left it after the
 * page was lost; the channel itself never writes that any more.
 */
export async function putBack(stub: object, messageId: string, { sentBefore }: { sentBefore: boolean }): Promise<void> {
  await runInDurableObject(stub as DurableObjectStub<undefined>, (_instance, state) => {
    const { sql } = state.storage;
    const row = sql.exec<{ status: string; phase: string | null; started_seen: number; render: string | null }>(
      "SELECT status, phase, started_seen, render FROM event WHERE message_id = ?", messageId).one();
    // Anything else could not have been put back by any version.
    expect(row).toMatchObject({ status: "playing", phase: "sent", started_seen: 0 });
    const render = { ...JSON.parse(row.render ?? "{}") as Record<string, unknown>, reason: "owner_changed", at: Date.now() };
    sql.exec(`UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, delivery_id = NULL, owner_gen = NULL,
      delivery_attempts = ?, render = ? WHERE message_id = ?`, sentBefore ? 1 : 0, JSON.stringify(render), messageId);
  });
}
