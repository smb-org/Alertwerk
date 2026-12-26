import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runInDurableObject } from "cloudflare:test-internal";
import { describe, expect, it } from "vitest";
import { dropExpiredResubHints, hasSubscribedBefore, rememberResubHint, RESUB_HINT_TTL_MS } from "../../src/channel/prior-sub";

describe("memory for resub notices", () => {
  it("expires, stays bounded and leaves nothing behind", async () => {
    const stub = env.CHANNEL.getByName("prior-sub-hints");
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      const stored = () => sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'sub_resub_hints'").toArray();
      const known = (userId: string, now: number) => hasSubscribedBefore(sql, { userId, eventAt: now, now, own: null });
      const now = 1_000_000;

      rememberResubHint(sql, "72", now);
      expect(known("72", now + 1)).toBe(true);
      expect(known("73", now + 1)).toBe(false);
      expect(known("72", now + RESUB_HINT_TTL_MS)).toBe(false);

      for (let index = 0; index < 600; index += 1) rememberResubHint(sql, String(1_000 + index), now + 1);
      expect(Object.keys(JSON.parse(stored()[0]!.value) as object)).toHaveLength(500);
      expect(known("1599", now + 2)).toBe(true);

      dropExpiredResubHints(sql, now + 2);
      expect(stored()).toHaveLength(1);
      dropExpiredResubHints(sql, now + 1 + RESUB_HINT_TTL_MS);
      expect(stored()).toEqual([]);
    });
  });
});
