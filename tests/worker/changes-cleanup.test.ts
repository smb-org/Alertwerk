import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetMediaDue, type ChangeContext, type MediaDueCache } from "../../src/channel/changes/context";
import {
  isMediaPurgeDue, nextChangeDueAt, purgeDueMedia, purgeOperationId, trimChanges, trimDueChanges
} from "../../src/channel/changes/cleanup";
import { recordChange } from "../../src/channel/changes/record";
import type { ElementState } from "../../src/channel/changes/state";
import { EVENT_VERSIONS } from "../../src/channel/constants";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { fixtureFor } from "../../src/fixtures";
import { CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES, MEDIA_TRASH_RETENTION_MS, type ChangeActor } from "../../src/shared/changes";
import { GOOGLE_TTS_VOICES } from "../../src/shared/voice";
import { actorHeaders, testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Row = Record<string, SqlStorageValue>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface ChannelRpc extends ChannelAlarmStub {
  activate(id: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  getAlarmForTest(): Promise<number | null>;
  drainBackgroundWorkForTest(): Promise<void>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<{ ok: boolean }>;
  setFetchFixturesForTest(responses: unknown[]): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string }>>;
  ingest(...args: unknown[]): Promise<string>;
  createCounter(label: string, actor: ChangeActor): Promise<{ ok: boolean }>;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const ACTOR: ChangeActor = { kind: "user", id: "person-1", login: "beispiel_mod", role: "manager" };
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

interface Channel { id: string; rpc: ChannelRpc; stub: DurableObjectStub }

/** An active channel with an empty history. */
async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(id);
  const rpc = stub as unknown as ChannelRpc;
  stubs.add(rpc);
  await rpc.activate(id);
  await within({ id, rpc, stub }, (ctx) => {
    for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'"]) {
      ctx.sql.exec(query);
    }
  });
  return { id, rpc, stub };
}

function within<T>(channel: Channel, run: (ctx: ChangeContext, instance: Json, state: DurableObjectState) => T | Promise<T>): Promise<T> {
  return runInDurableObject(channel.stub, (instance: unknown, state: DurableObjectState) => {
    const { sql } = state.storage;
    return run({
      sql, transaction: (action) => state.storage.transactionSync(action),
      readKv: (key) => sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null,
      writeKv: (key, value) => { sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, value); }
    }, instance as Json, state);
  });
}

const rows = (ctx: ChangeContext, query: string, ...values: SqlStorageValue[]): Row[] => ctx.sql.exec(query, ...values).toArray();
const sql = (channel: Channel, query: string, ...values: SqlStorageValue[]): Promise<Row[]> =>
  within(channel, (ctx) => rows(ctx, query, ...values));
const count = (ctx: ChangeContext, table: string): number => Number(rows(ctx, `SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);

/** A medium with its file. Without `trashedAt` its deletion was begun before there was a trash. */
async function addMedium(channel: Channel, name: string, trashedAt: number | null, pending = 1): Promise<{ id: number; key: string }> {
  const key = `c/${channel.id}/media/${name}`;
  await env.MEDIA.put(key, PNG);
  const [row] = await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion, trashed_at)
    VALUES (?, 'image', 'image/png', 9, ?, 1, ?, ?) RETURNING id`, key, name, pending, trashedAt);
  // Written past the channel, which therefore still remembers when the next medium was due.
  await within(channel, (_ctx, instance) => { forgetMediaDue({ mediaDue: instance.mediaDue as MediaDueCache }); });
  return { id: row!.id as number, key };
}

const ownMedia = (channel: Channel): Promise<Row[]> =>
  sql(channel, "SELECT id, pending_deletion, trashed_at FROM media WHERE r2_key NOT LIKE 'default/%' ORDER BY id");
const purges = (channel: Channel): Promise<Row[]> => sql(channel, `SELECT element.*, entry.* FROM change_entry AS entry
  JOIN change_element AS element ON element.seq = entry.seq WHERE entry.action = 'purge' ORDER BY entry.seq`);
const files = async (channel: Channel): Promise<number> => (await env.MEDIA.list({ prefix: `c/${channel.id}/` })).objects.length;

const alarm = async (channel: Channel): Promise<void> => {
  await runDurableObjectAlarm(channel.stub);
  await channel.rpc.drainBackgroundWorkForTest();
};
const setBucket = (channel: Channel, remove: (key: string) => Promise<unknown>): Promise<void> =>
  within(channel, (_ctx, instance) => { instance.env = { ...(instance.env as Json), MEDIA: { delete: remove } }; });
const quiet = (): unknown => vi.spyOn(console, "error").mockImplementation(() => undefined);

const state = (bytes: number): ElementState => ({ key: "k", name: "k", row: { text: "x".repeat(bytes) }, print: "p", refs: null });

/** One entry with `elements` states of about `bytes` each. */
function addEntry(ctx: ChangeContext, now: number, elements = 1, bytes = 10, deleted = false): number {
  let seq = 0;
  ctx.transaction(() => {
    seq = recordChange(ctx, { actor: ACTOR, action: "update", now, elements: (function* () {
      for (let i = 0; i < elements; i += 1) {
        yield { kind: "settings" as const, key: `k${String(i)}`, name: "k", before: state(bytes),
          after: deleted ? null : state(bytes), summary: {}, guarded: false };
      }
    })() });
  });
  return seq;
}

function expectSums(ctx: ChangeContext): void {
  const sums = rows(ctx, `SELECT COALESCE(SUM(state_bytes), 0) AS total,
    COALESCE(SUM(CASE WHEN guarded = 1 THEN state_bytes END), 0) AS guarded FROM change_element`)[0]!;
  expect(Number(ctx.readKv("change_state_bytes") ?? 0)).toBe(sums.total);
  expect(Number(ctx.readKv("change_guarded_bytes") ?? 0)).toBe(sums.guarded);
}

describe("Aufräumen des Verlaufs", () => {
  it("nach 90 Tagen sind Eintrag und Elemente weg, die Summen in `kv` stimmen; verlängerte Einträge bleiben", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      const old = addEntry(ctx, DAY, 3);
      const deleted = addEntry(ctx, DAY, 2, 50, true);
      const extended = addEntry(ctx, DAY, 1, 70, true);
      const young = addEntry(ctx, 2 * DAY);
      ctx.sql.exec("UPDATE change_entry SET expires_at = expires_at + ? WHERE seq = ?", 5 * DAY, extended);
      const end = DAY + CHANGE_RETENTION_MS;
      expect(trimChanges(ctx, end - 1)).toBe(0);
      expect(count(ctx, "change_entry")).toBe(4);
      expect(trimChanges(ctx, end)).toBe(2);
      expect(rows(ctx, "SELECT seq FROM change_entry ORDER BY seq").map((row) => row.seq)).toEqual([extended, young]);
      expect(rows(ctx, "SELECT DISTINCT seq FROM change_element ORDER BY seq").map((row) => row.seq)).toEqual([extended, young]);
      expect([old, deleted]).not.toContain(extended);
      expect(Number(ctx.readKv("change_guarded_bytes"))).toBeGreaterThan(0);
      expectSums(ctx);
      expect(trimChanges(ctx, end + 5 * DAY)).toBe(2);
      expect(count(ctx, "change_element")).toBe(0);
      expectSums(ctx);
    });
  });

  it("ein Regelstand, der an einem später gelöschten Alert hängt, bleibt so lange wie der Alert", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      const refs = { alerts: [], lists: [], counters: [], webhooks: [] };
      ctx.transaction(() => { recordChange(ctx, { actor: ACTOR, action: "update", now: DAY, elements: [
        { kind: "rule", key: "regel", name: "regel", before: { ...state(5), refs }, after: null, summary: {}, guarded: true }] }); });
      ctx.sql.exec("UPDATE change_element SET removed = ?", JSON.stringify([{ alert_record_ids: ["alert-1"] }]));
      ctx.transaction(() => { recordChange(ctx, { actor: ACTOR, action: "delete", now: 40 * DAY, elements: [
        { kind: "alert", key: "alert-1", name: "a", before: state(5), after: null, summary: {}, guarded: false }] }); });
      expect(trimChanges(ctx, 40 * DAY + CHANGE_RETENTION_MS - 1)).toBe(0);
      expect(count(ctx, "change_element")).toBe(2);
      expect(trimChanges(ctx, 40 * DAY + CHANGE_RETENTION_MS)).toBe(2);
    });
  });

  it("höchstens 500 Einträge je Tick, der Rest folgt", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      for (let i = 0; i < 501; i += 1) addEntry(ctx, DAY);
    });
    await alarm(channel);
    await within(channel, (ctx) => { expect(count(ctx, "change_entry")).toBe(1); expectSums(ctx); });
    expect(await channel.rpc.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    await alarm(channel);
    await within(channel, (ctx) => { expect(count(ctx, "change_entry")).toBe(0); expect(count(ctx, "change_element")).toBe(0); });
    expect(await channel.rpc.getAlarmForTest()).toBeGreaterThan(Date.now());
  });

  it("ein Eintrag mit sehr vielen Elementen geht über mehrere Ticks, der Eintrag selbst zuletzt", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      addEntry(ctx, DAY, 4_500);
      const now = DAY + CHANGE_RETENTION_MS;
      const left: number[] = [];
      while (count(ctx, "change_entry") > 0 && left.length < 10) {
        trimChanges(ctx, now);
        expectSums(ctx);
        left.push(count(ctx, "change_element"));
        if (left.at(-1)! > 0) expect(nextChangeDueAt(ctx, now)).toBeLessThanOrEqual(now);
      }
      expect(left).toEqual([2_500, 500, 0]);
      expect(nextChangeDueAt(ctx, now)).toBeNull();
    });
  });

  it("große Stände: je Tick begrenzt nach Größe, auch über mehrere Einträge", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      const million = 1_000 * 1_000;
      addEntry(ctx, DAY, 12, million, true);
      addEntry(ctx, DAY, 1, million);
      const now = DAY + CHANGE_RETENTION_MS;
      expect(trimChanges(ctx, now)).toBe(0);
      const left = count(ctx, "change_element");
      expect(left).toBeGreaterThanOrEqual(3);
      expect(left).toBeLessThan(8);
      expectSums(ctx);
      expect(trimChanges(ctx, now)).toBe(2);
      expectSums(ctx);
    });
  });

  it("falsche Summen werden berichtigt statt negativ", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      addEntry(ctx, DAY, 1, 500, true);
      addEntry(ctx, 9 * DAY, 1, 50, true);
      ctx.writeKv("change_state_bytes", "7");
      ctx.writeKv("change_guarded_bytes", "7");
      trimChanges(ctx, DAY + CHANGE_RETENTION_MS);
      expectSums(ctx);
    });
  });

  it("scheitert das Löschen, bleibt alles stehen und der nächste Versuch wartet eine Stunde", async () => {
    const channel = await addChannel();
    const logged = quiet();
    await within(channel, (ctx) => {
      addEntry(ctx, DAY);
      const now = 200 * DAY;
      ctx.sql.exec("CREATE TRIGGER broken BEFORE DELETE ON change_entry BEGIN SELECT RAISE(ABORT, 'kaputt'); END");
      trimDueChanges(ctx, now);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(count(ctx, "change_element")).toBe(1);
      expectSums(ctx);
      expect(nextChangeDueAt(ctx, now)).toBe(now + HOUR);
      ctx.sql.exec("DROP TRIGGER broken");
      trimDueChanges(ctx, now + HOUR - 1);
      expect(count(ctx, "change_entry")).toBe(1);
      trimDueChanges(ctx, now + HOUR);
      expect(count(ctx, "change_entry")).toBe(0);
      expect(nextChangeDueAt(ctx, now + HOUR)).toBeNull();
    });
  });
});

describe("Schemaversion", () => {
  it("auf einem anderen Schema wird nichts endgültig gelöscht und nichts geplant", async () => {
    const channel = await addChannel();
    const now = Date.now();
    await addMedium(channel, "a.png", now - 31 * DAY);
    await within(channel, (ctx) => {
      addEntry(ctx, DAY);
      for (const version of [SCHEMA_VERSION - 1, SCHEMA_VERSION + 1]) {
        ctx.writeKv("schema_version", String(version));
        trimDueChanges(ctx, now);
        expect(isMediaPurgeDue(ctx, now)).toBe(false);
        expect(nextChangeDueAt(ctx, now)).toBeNull();
        expect(count(ctx, "change_entry")).toBe(1);
      }
      ctx.writeKv("schema_version", String(SCHEMA_VERSION));
      expect(isMediaPurgeDue(ctx, now)).toBe(true);
    });
  });
});

describe("Papierkorb leeren", () => {
  it("nach 30 Tagen: erst `trashed_at` leeren, dann R2, dann Zeile, mit System-Eintrag `purge`", async () => {
    const channel = await addChannel();
    const now = Date.now();
    const due = await addMedium(channel, "alt.png", now - MEDIA_TRASH_RETENTION_MS);
    const young = await addMedium(channel, "jung.png", now - MEDIA_TRASH_RETENTION_MS + HOUR);
    await addMedium(channel, "da.png", null, 0);
    await within(channel, async (ctx) => {
      const seen: unknown[] = [];
      await purgeDueMedia(ctx, { delete: async (key: string) => {
        seen.push(key, rows(ctx, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", due.id));
        await env.MEDIA.delete(key);
      } }, now);
      expect(seen).toEqual([due.key, [{ pending_deletion: 1, trashed_at: null }]]);
      expect(nextChangeDueAt(ctx, now)).toBe(now + HOUR);
    });
    expect((await ownMedia(channel)).map((row) => row.id)).toEqual([young.id, young.id + 1]);
    expect(await files(channel)).toBe(2);
    const entries = await purges(channel);
    expect(entries).toMatchObject([{ actor_kind: "system", actor_id: null, reason: "trash_expired", element_kind: "media",
      element_key: String(due.id), element_name: "alt.png", before: null, state_version: null, at: now,
      operation_id: purgeOperationId(due.id) }]);
    expect(JSON.stringify(entries)).not.toContain(due.key);
  });

  for (const [step, trigger] of [["vor dem Leeren von `trashed_at`", "UPDATE ON media"], ["vor dem Löschen der Zeile", "DELETE ON media"]] as const) {
    it(`Abbruch ${step} wird beim nächsten Lauf beendet, mit genau einem Eintrag`, async () => {
      const channel = await addChannel();
      quiet();
      const now = Date.now();
      await addMedium(channel, "a.png", now - 31 * DAY);
      await sql(channel, `CREATE TRIGGER broken BEFORE ${trigger} BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
      await within(channel, (ctx) => purgeDueMedia(ctx, env.MEDIA, now));
      expect(await ownMedia(channel)).toHaveLength(1);
      expect(await files(channel)).toBe(trigger.startsWith("UPDATE") ? 1 : 0);
      await sql(channel, "DROP TRIGGER broken");
      await within(channel, (ctx) => purgeDueMedia(ctx, env.MEDIA, now + HOUR));
      expect(await ownMedia(channel)).toEqual([]);
      expect(await files(channel)).toBe(0);
      expect(await purges(channel)).toHaveLength(1);
    });
  }

  it("Neustart während R2 löscht: der nächste Lauf beendet es, ohne Alarm-Dauerschleife", async () => {
    const channel = await addChannel();
    const now = Date.now();
    await addMedium(channel, "a.png", now - 31 * DAY);
    // Not awaited: the object goes while R2 has not answered.
    await within(channel, (ctx) => { void purgeDueMedia(ctx, { delete: () => new Promise(() => undefined) }, now); });
    expect(await ownMedia(channel)).toMatchObject([{ pending_deletion: 1, trashed_at: null }]);
    await evictDurableObject(channel.stub);
    await within(channel, async (ctx) => {
      expect(nextChangeDueAt(ctx, now)).toBe(now + HOUR);
      await purgeDueMedia(ctx, env.MEDIA, now + HOUR);
    });
    expect(await ownMedia(channel)).toEqual([]);
    expect(await files(channel)).toBe(0);
    expect(await purges(channel)).toHaveLength(1);
  });

  it("R2-Fehler wird später erfolgreich wiederholt, frühestens nach einer Stunde; vorzeitig Geleertes ist sofort fällig", async () => {
    const channel = await addChannel();
    const logged = quiet() as { mock: { calls: unknown[][] } };
    const now = Date.now();
    const failing = await addMedium(channel, "a.png", now - 31 * DAY);
    await within(channel, async (ctx) => {
      await purgeDueMedia(ctx, { delete: async (key: string) => { throw new Error(`r2_unavailable ${key}`); } }, now);
      expect(nextChangeDueAt(ctx, now)).toBe(now + HOUR);
    });
    expect(JSON.stringify(logged.mock.calls)).toContain("media_purge_failed");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(failing.key);
    const emptied = await addMedium(channel, "von-hand.png", null);
    const expired = await addMedium(channel, "auch-alt.png", now - 40 * DAY);
    await within(channel, async (ctx) => {
      expect(nextChangeDueAt(ctx, now)).toBeLessThanOrEqual(now);
      const keys: string[] = [];
      const bucket = { delete: async (key: string) => { keys.push(key); await env.MEDIA.delete(key); } };
      await purgeDueMedia(ctx, bucket, now + 1);
      expect(keys).toEqual([emptied.key]);
      expect(nextChangeDueAt(ctx, now + 1)).toBe(now + HOUR);
      await purgeDueMedia(ctx, bucket, now + HOUR);
      expect(keys).toEqual([emptied.key, expired.key, failing.key]);
      expect(rows(ctx, "SELECT id FROM media WHERE r2_key NOT LIKE 'default/%'")).toEqual([]);
    });
    expect(await purges(channel)).toHaveLength(3);
  });

  it("dauerhaft Scheiternde wechseln sich ab, sodass jedes Medium drankommt", async () => {
    const channel = await addChannel();
    quiet();
    const now = Date.now();
    const media: Array<{ id: number; key: string }> = [];
    for (let i = 0; i < 6; i += 1) media.push(await addMedium(channel, `${String(i)}.png`, now - 40 * DAY + i));
    const good = media[5]!;
    let isDown = true;
    await within(channel, async (ctx) => {
      const tried = new Set<string>();
      const bucket = { delete: async (key: string) => {
        tried.add(key);
        if (isDown || key !== good.key) throw new Error("r2_unavailable");
        await env.MEDIA.delete(key);
      } };
      // All six fail once, then only the last one could be deleted.
      for (const hour of [0, 1]) await purgeDueMedia(ctx, bucket, now + hour * HOUR);
      expect(tried.size).toBe(6);
      isDown = false;
      for (const hour of [2, 3]) await purgeDueMedia(ctx, bucket, now + hour * HOUR);
      expect(rows(ctx, "SELECT id FROM media WHERE id = ?", good.id)).toEqual([]);
      // The others keep taking turns.
      for (const hour of [4, 5]) {
        tried.clear();
        await purgeDueMedia(ctx, bucket, now + hour * HOUR);
        expect(tried.size).toBe(5);
      }
    });
    expect(await ownMedia(channel)).toHaveLength(5);
  });

  it("höchstens 5 Dateien je Tick, der Rest folgt", async () => {
    const channel = await addChannel();
    for (let i = 0; i < 6; i += 1) await addMedium(channel, `${String(i)}.png`, Date.now() - 31 * DAY);
    await alarm(channel);
    expect(await files(channel)).toBe(1);
    expect(await channel.rpc.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect(await files(channel)).toBe(0);
    expect(await purges(channel)).toHaveLength(6);
  });

  it("ein vor Schritt 0 abgebrochenes Löschen (`pending_deletion` 1 ohne `trashed_at`) wird abgeschlossen", async () => {
    const channel = await addChannel();
    const { id } = await addMedium(channel, "halb.png", null);
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect(await files(channel)).toBe(0);
    expect(await purges(channel)).toMatchObject([{ element_key: String(id), actor_kind: "system", reason: "deletion_resumed" }]);
  });

  it("ein Medium ohne Löscheintrag, älter als 90 Tage, wird geleert", async () => {
    const channel = await addChannel();
    await addMedium(channel, "uralt.png", Date.now() - CHANGE_RETENTION_MS - DAY);
    await evictDurableObject(channel.stub);
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect(await sql(channel, "SELECT action FROM change_entry")).toEqual([{ action: "purge" }]);
  });

  it("steht das endgültige Löschen schon im Verlauf, entsteht kein zweiter Eintrag", async () => {
    const channel = await addChannel();
    const { id } = await addMedium(channel, "von-hand.png", null);
    await within(channel, (ctx) => { ctx.transaction(() => { recordChange(ctx, { actor: ACTOR, action: "purge", now: Date.now(),
      operationId: purgeOperationId(id), elements: [] }); }); });
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect(await sql(channel, "SELECT actor_kind FROM change_entry WHERE action = 'purge'")).toEqual([{ actor_kind: "user" }]);
  });

  it("voller geschützter Platz hält nichts auf", async () => {
    const channel = await addChannel();
    await addMedium(channel, "a.png", Date.now() - 31 * DAY);
    await within(channel, (ctx) => {
      ctx.writeKv("change_state_bytes", String(CHANGE_STATE_LIMIT_BYTES));
      ctx.writeKv("change_guarded_bytes", String(CHANGE_STATE_LIMIT_BYTES));
      ctx.sql.exec(`INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version, state_bytes,
        before, guarded) VALUES (0, 'settings', 'voll', 'voll', '{}', 17, ?, '{}', 1)`, CHANGE_STATE_LIMIT_BYTES);
    });
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect(await purges(channel)).toHaveLength(1);
  });

  for (const [kind, trashedAt] of [["aus dem Papierkorb", Date.now() - 31 * DAY], ["ohne `trashed_at`", null]] as const) {
    it(`ohne Eintrag wird ein Medium ${kind} nie gelöscht, hält aber andere nicht auf`, async () => {
      const channel = await addChannel();
      const now = Date.now();
      const broken = await addMedium(channel, "defekt.png", trashedAt);
      await sql(channel, `CREATE TRIGGER broken BEFORE INSERT ON change_element WHEN NEW.element_name = 'defekt.png'
        BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
      quiet();
      for (let hour = 0; hour < 4; hour += 1) {
        const other = await addMedium(channel, `gut-${String(hour)}.png`, now - 31 * DAY);
        await within(channel, async (ctx) => {
          await purgeDueMedia(ctx, env.MEDIA, now + hour * HOUR);
          expect(nextChangeDueAt(ctx, now + hour * HOUR)).toBe(now + (hour + 1) * HOUR);
        });
        expect(await ownMedia(channel)).toEqual([{ id: broken.id, pending_deletion: 1, trashed_at: trashedAt }]);
        expect(await env.MEDIA.head(broken.key)).not.toBeNull();
        expect(await env.MEDIA.head(other.key)).toBeNull();
      }
      await sql(channel, "DROP TRIGGER broken");
      await within(channel, (ctx) => purgeDueMedia(ctx, env.MEDIA, now + 4 * HOUR));
      expect(await ownMedia(channel)).toEqual([]);
      expect(await files(channel)).toBe(0);
      expect((await purges(channel)).filter((entry) => entry.element_key === String(broken.id))).toHaveLength(1);
    });
  }

  it("ein hängendes R2 endet an der Frist und gilt als Fehler", async () => {
    const channel = await addChannel();
    quiet();
    const now = Date.now();
    await addMedium(channel, "a.png", now - 31 * DAY);
    await addMedium(channel, "b.png", now - 31 * DAY);
    await within(channel, async (ctx) => {
      const remove = vi.fn(() => new Promise(() => undefined));
      await purgeDueMedia(ctx, { delete: remove }, now, 5, Date.now() + 50);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(nextChangeDueAt(ctx, now)).toBe(now + HOUR);
    });
  });

  it("nimmt nichts mit, was während des Laufs zurückgeholt wurde, und nie die Startmedien", async () => {
    const channel = await addChannel();
    const now = Date.now();
    await addMedium(channel, "a.png", now - 32 * DAY);
    const kept = await addMedium(channel, "b.png", now - 31 * DAY);
    await sql(channel, "UPDATE media SET pending_deletion = 1 WHERE r2_key LIKE 'default/%'");
    await within(channel, async (ctx) => {
      const keys: string[] = [];
      await purgeDueMedia(ctx, { delete: async (key: string) => {
        keys.push(key);
        ctx.sql.exec("UPDATE media SET pending_deletion = 0, trashed_at = NULL WHERE id = ?", kept.id);
      } }, now);
      expect(keys).toHaveLength(1);
      expect(nextChangeDueAt(ctx, now)).toBe(now + CHANGE_RETENTION_MS); // Only the entry that was just written.
    });
    expect(await ownMedia(channel)).toEqual([{ id: kept.id, pending_deletion: 0, trashed_at: null }]);
    expect((await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'default/%'"))).toHaveLength(2);
  });

  it("nach endgültigem Löschen wird die ID eines Mediums nicht neu vergeben", async () => {
    const channel = await addChannel();
    const { id } = await addMedium(channel, "a.png", Date.now() - 31 * DAY);
    await alarm(channel);
    expect(await ownMedia(channel)).toEqual([]);
    expect((await addMedium(channel, "neu.png", null, 0)).id).toBeGreaterThan(id);
  });
});

describe("Alarm", () => {
  it("wiederholtes `nextWake()` liest die Medien nicht erneut, und nach jeder Änderung stimmt der Alarm", async () => {
    const channel = await addChannel();
    const { id } = await addMedium(channel, "a.png", null, 0);
    await within(channel, async (ctx, instance, state) => {
      ctx.writeKv("admin", JSON.stringify({ suspended: true }));
      let reads = 0;
      const original = (instance.changeContext as () => ChangeContext).bind(instance);
      instance.changeContext = (): ChangeContext => {
        const context = original();
        const exec = (query: string, ...values: SqlStorageValue[]): unknown => {
          if (/^\s*SELECT[^;]* FROM media WHERE pending_deletion = 1/u.test(query)) reads += 1;
          return context.sql.exec(query, ...values);
        };
        return { ...context, sql: { exec } as unknown as SqlStorage };
      };
      const wake = (): Promise<void> => (instance.nextWake as () => Promise<void>).call(instance);
      const remove = (): Promise<Response> => (instance.fetch as (request: Request) => Promise<Response>).call(instance,
        new Request(`https://channel.internal/media/${String(id)}`, { method: "DELETE",
          headers: { ...actorHeaders(), "content-type": "application/json" }, body: "{}" }));
      await wake();
      reads = 0;
      for (let i = 0; i < 5; i += 1) await wake();
      expect(reads).toBe(0);

      // A deletion that is rolled back changes nothing.
      const planned = await state.storage.getAlarm();
      quiet();
      ctx.sql.exec("CREATE TRIGGER broken BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'kaputt'); END");
      expect((await remove()).status).toBe(500);
      await wake();
      expect(await state.storage.getAlarm()).toBe(planned);
      ctx.sql.exec("DROP TRIGGER broken");

      expect((await remove()).status).toBe(204);
      const dueAt = Number(rows(ctx, "SELECT trashed_at FROM media WHERE id = ?", id)[0]!.trashed_at) + MEDIA_TRASH_RETENTION_MS;
      expect(await state.storage.getAlarm()).toBe(dueAt);
      expect(reads).toBe(1);
      await wake();
      expect(await state.storage.getAlarm()).toBe(dueAt);
      expect(reads).toBe(1);
    });
  });

  it("nach dem Löschen eines Mediums ist die nächste Frist geplant", async () => {
    const channel = await addChannel();
    const { id } = await addMedium(channel, "a.png", null, 0);
    // The hourly work of an active channel comes first; without it, only the history counts.
    await within(channel, (ctx) => { ctx.writeKv("admin", JSON.stringify({ suspended: true })); });
    await channel.rpc.deleteAlarmForTest();
    const response = await channel.rpc.fetch(new Request(`https://channel.internal/media/${String(id)}`, { method: "DELETE",
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: "{}" }));
    expect(response.status).toBe(204);
    const [medium] = await ownMedia(channel);
    expect(await channel.rpc.getAlarmForTest()).toBe(Number(medium!.trashed_at) + MEDIA_TRASH_RETENTION_MS);
  });

  const putVoice = (): Request => new Request("https://channel.internal/voices", { method: "PUT",
    headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ voice: GOOGLE_TTS_VOICES[1] }) });

  it("gesperrter Kanal ohne Alarm: Schreiben über Route und Methode plant den Ablauf des Eintrags", async () => {
    for (const write of [
      async (channel: Channel) => { expect((await channel.rpc.fetch(putVoice())).status).toBe(200); },
      async (channel: Channel) => { expect(await channel.rpc.createCounter("Tode", testActor)).toMatchObject({ ok: true }); }
    ]) {
      const channel = await addChannel();
      await within(channel, (ctx) => { ctx.writeKv("admin", JSON.stringify({ suspended: true })); });
      await channel.rpc.deleteAlarmForTest();
      expect(await channel.rpc.getAlarmForTest()).toBeNull();
      await write(channel);
      const entries = await sql(channel, "SELECT expires_at FROM change_entry");
      expect(entries).toHaveLength(1);
      expect(await channel.rpc.getAlarmForTest()).toBe(entries[0]!.expires_at);
    }
  });

  it("aktiver Kanal: Schreiben plant nicht zusätzlich", async () => {
    const channel = await addChannel();
    await within(channel, async (_ctx, instance) => {
      const wake = vi.spyOn(instance as { nextWake(): Promise<void> }, "nextWake");
      expect((await (instance.fetch as (request: Request) => Promise<Response>).call(instance, putVoice())).status).toBe(200);
      expect(await (instance.createCounter as (label: string, actor: ChangeActor) => Promise<Json>)
        .call(instance, "Tode", testActor)).toMatchObject({ ok: true });
      expect(wake).not.toHaveBeenCalled();
    });
    expect(await sql(channel, "SELECT seq FROM change_entry")).toHaveLength(2);
  });

  it("gesperrter Kanal: Fristen laufen, sonst passiert nichts", async () => {
    const channel = await addChannel();
    await channel.rpc.setSuspended(true, null, testActor);
    const [suspension] = await sql(channel, "SELECT expires_at FROM change_entry WHERE action = 'suspend'");
    expect(await channel.rpc.getAlarmForTest()).toBe(suspension!.expires_at);

    await addMedium(channel, "alt.png", Date.now() - 31 * DAY);
    const trashedAt = Date.now() - 10 * DAY;
    await addMedium(channel, "jung.png", trashedAt);
    await within(channel, (ctx) => { addEntry(ctx, DAY); });
    const before = (await channel.rpc.fetchCallsForTest()).length;
    const sentBefore = await sql(channel, "SELECT * FROM event");
    await alarm(channel);

    expect(await ownMedia(channel)).toMatchObject([{ trashed_at: trashedAt }]);
    expect(await files(channel)).toBe(1);
    expect(await sql(channel, "SELECT seq FROM change_entry WHERE at = ?", DAY)).toEqual([]);
    expect(await channel.rpc.fetchCallsForTest()).toHaveLength(before);
    expect(await sql(channel, "SELECT * FROM event")).toEqual(sentBefore);
    expect(await channel.rpc.getAlarmForTest()).toBe(trashedAt + MEDIA_TRASH_RETENTION_MS);
  });

  it("ein langsames R2 hält weder den Tick noch einen Alert auf und startet nicht doppelt", async () => {
    const channel = await addChannel();
    await addMedium(channel, "alt.png", Date.now() - 31 * DAY);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[] = [];
    await within(channel, (_ctx, instance) => {
      const bucket = (instance.env as Json).MEDIA as R2Bucket;
      instance.env = { ...(instance.env as Json), MEDIA: { get: bucket.get.bind(bucket), put: bucket.put.bind(bucket),
        delete: async (key: string) => { calls.push(key); await held; await bucket.delete(key); } } };
    });
    await runDurableObjectAlarm(channel.stub); // Returns although the file is not deleted yet.
    expect(calls).toHaveLength(1);
    // Nothing is planned for right now while the file is being deleted.
    expect(await channel.rpc.getAlarmForTest()).toBeGreaterThan(Date.now());
    const follow = "channel.follow";
    expect(await channel.rpc.ingest(follow, EVENT_VERSIONS[follow], "waehrenddessen", Date.now(),
      fixtureFor(follow, { broadcasterId: channel.id, actorId: uniqueTwitchId() }))).toBe("accepted");
    await runDurableObjectAlarm(channel.stub);
    const [event] = await sql(channel, "SELECT status FROM event WHERE message_id = 'waehrenddessen'");
    expect(event!.status).not.toBe("pending_eval");
    expect(calls).toHaveLength(1);
    release();
    await channel.rpc.drainBackgroundWorkForTest();
    expect(await ownMedia(channel)).toEqual([]);
  });

  it("scheitert das Aufräumen, läuft der Tick trotzdem durch und plant keinen sofortigen Alarm", async () => {
    const channel = await addChannel();
    quiet();
    await within(channel, (ctx) => { addEntry(ctx, DAY); });
    await addMedium(channel, "a.png", Date.now() - 31 * DAY);
    await setBucket(channel, async () => { throw new Error("r2_unavailable"); });
    await sql(channel, "CREATE TRIGGER broken BEFORE DELETE ON change_entry BEGIN SELECT RAISE(ABORT, 'kaputt'); END");
    await alarm(channel);
    expect(await channel.rpc.getAlarmForTest()).toBeGreaterThan(Date.now() + 1_000);
    expect(await ownMedia(channel)).toHaveLength(1);
  });
});
