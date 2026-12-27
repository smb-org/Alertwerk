import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { nextChangeDueAt } from "../../src/channel/changes/cleanup";
import type { ChangeContext } from "../../src/channel/changes/context";
import { DirectoryObject } from "../../src/directory";
import { fixtureFor } from "../../src/fixtures";
import { handleRequest } from "../../src/index";
import { CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES, MEDIA_TRASH_RETENTION_MS } from "../../src/shared/changes";
import { GOOGLE_TTS_VOICES } from "../../src/shared/voice";
import { addChannel, addManager, call, chat, check, directory, identity, IGNORE, insertElement, insertEntry, lastSeq,
  manageChannels, merge, newAlert, newRule, openOverlay, person, planned, play, remove, ruleBody, save, send, snapshot, sql,
  testEnv, video, type Channel, type Json, type Person } from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";

manageChannels();

const DAY = 24 * 60 * 60 * 1_000;
const TOPFI = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" };

const post = (channel: Channel, body: Json, by?: Person): Promise<Response> => send(channel, "POST", "/changes/restore", body, by);

/** Checks and applies, as the dashboard does it. */
async function restore(channel: Channel, seqs: number[], more: Json = {}, by?: Person): Promise<Json> {
  const { plan_id } = await check(channel, seqs, more);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id }, by);
}

async function refused(response: Promise<Response>): Promise<[number, Json]> {
  const answer = await response;
  return [answer.status, await answer.json()];
}

const one = async (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json> => {
  const rows = await sql(channel, query, ...bindings);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const row = (channel: Channel, table: "alert" | "rule" | "user_list", record: Json): Promise<Json> =>
  one(channel, `SELECT * FROM ${table} WHERE record_id = ?`, record.record_id as string);
const elements = (channel: Channel, seq: number): Promise<Json[]> =>
  sql(channel, "SELECT * FROM change_element WHERE seq = ? ORDER BY id", seq);
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;
const newList = (channel: Channel, name = "Gäste"): Promise<Json> =>
  call(channel, "POST", "/lists", { name, expected_revision: 0 });
const addMember = async (channel: Channel, list: Json, id: string): Promise<void> => {
  await call(channel, "POST", `/lists/${String(list.id)}/members`, { user_id: id, login: `g${id}`, display_name: `G${id}`,
    ...identity(await row(channel, "user_list", list)) });
};
const counterValue = async (channel: Channel, name = "tore"): Promise<number> =>
  (await one(channel, "SELECT value FROM counter WHERE name = ?", name)).value as number;
const count = async (channel: Channel, value: number): Promise<void> => {
  await sql(channel, "UPDATE counter SET value = ? WHERE name = 'tore'", value);
};
/** Resets a new counter „Tore“ from 40 and returns the entry. */
async function resetCounter(channel: Channel): Promise<number> {
  await call(channel, "POST", "/counters", { label: "Tore" });
  await count(channel, 40);
  await call(channel, "POST", "/counters/tore/reset");
  return lastSeq(channel);
}
/** Everything until now gets older than the time entries live; of that only `seqs` are gone, the others were extended. */
async function expireAll(channel: Channel, seqs: number[]): Promise<void> {
  await sql(channel, "UPDATE change_entry SET at = at - ? WHERE seq <= ?", CHANGE_RETENTION_MS, Math.max(...seqs));
  await sql(channel, "UPDATE change_entry SET expires_at = 1 WHERE seq IN (SELECT value FROM json_each(?))", JSON.stringify(seqs));
}
/** Rows without what may differ after a restore. */
const content = (item: Json): Json =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !["id", "revision", "updated_at"].includes(key)));
const order = async (channel: Channel, type = "channel.cheer"): Promise<Json[]> =>
  sql(channel, "SELECT id, record_id, name, position, revision, is_fallback FROM rule WHERE event_type = ? ORDER BY position, id", type);

/** A rule with alert, video, list and counter, everything deleted again one by one. */
async function deletedGroup(channel: Channel): Promise<{ seqs: number[]; before: Json; records: Json }> {
  const clip = await video(channel, "clip.mp4");
  const alert = await newAlert(channel, "Tanz", clip);
  const list = await newList(channel);
  await addMember(channel, list, "71");
  await call(channel, "POST", "/counters", { label: "Tore" });
  await count(channel, 42);
  const rule = await newRule(channel, [play(alert, 60, chat("Danke")), { weight_pct: 40, actions: [chat("Hallo")] }], {
    always_actions: [{ type: "counter", counter: "tore", delta: 1 }],
    conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] } });
  const read = async (): Promise<Json> => ({ alert: content(await row(channel, "alert", alert)), rule: content(await row(channel, "rule", rule)),
    list: content(await row(channel, "user_list", list)), members: await sql(channel, "SELECT * FROM list_member"),
    counter: content(await one(channel, "SELECT * FROM counter WHERE name = 'tore'")),
    media: await sql(channel, "SELECT * FROM media") });
  const before = await read();
  const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert),
    await remove(channel, "/lists", await row(channel, "user_list", list))];
  for (const path of ["/counters/tore", `/media/${String(clip)}`]) {
    await call(channel, "DELETE", path);
    seqs.push(await lastSeq(channel));
  }
  return { seqs, before, records: { alert, rule, list, clip, read } };
}

describe("Zurückholen anwenden", () => {
  it("alles in einer Transaktion, ein Eintrag mit allen Elementen und Quelle", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const { seqs, before, records } = await deletedGroup(channel);
    const last = await lastSeq(channel);
    const result = await restore(channel, seqs, {}, manager);
    expect(result).toEqual({ seq: last + 1, restored: 5, chat_rules: [] });
    expect(await (records.read as () => Promise<Json>)()).toEqual(before);
    expect(await one(channel, "SELECT * FROM change_entry WHERE seq > ?", last)).toMatchObject({ seq: result.seq, action: "restore",
      origin: "restore", actor_kind: "user", actor_id: manager.id, actor_login: manager.login, actor_role: "manager",
      operation_id: expect.any(String) });
    expect((await elements(channel, result.seq as number)).map((item) => [item.element_kind, item.element_key, item.source_seq, item.before]))
      .toEqual([["media", String(records.clip), seqs[4], null], ["list", records.list.record_id, seqs[2], null], ["counter", "tore", seqs[3], null],
        ["alert", records.alert.record_id, seqs[1], null], ["rule", records.rule.record_id, seqs[0], null]]);
    expect(await kv(channel, "counter_name_tombstones")).toBe("[]");
    // Everything is back, so there is nothing left to do.
    expect((await check(channel, seqs)).applicable).toBe(false);
  });

  it("ein gemeinsamer Löscheintrag mit gelöschten Alerts und geänderten Regeln", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const rule = await newRule(channel, [play(a, 50), play(b, 50)]);
    const before = content(await row(channel, "rule", rule));
    const seq = (await save(channel, rule, [IGNORE])).seq as number;
    await merge(channel, seq, await remove(channel, "/alerts", a), await remove(channel, "/alerts", b));
    expect((await restore(channel, [seq])).restored).toBe(3);
    expect(content(await row(channel, "rule", rule))).toEqual(before);
    expect((await sql(channel, "SELECT name FROM alert WHERE name IN ('A', 'B') ORDER BY name")).map((item) => item.name as string)).toEqual(["A", "B"]);
  });

  it("ein Fehler an jeder Stelle lässt den Kanal, wie er war", async () => {
    const channel = await addChannel();
    const { seqs, records } = await deletedGroup(channel);
    const other = await newAlert(channel, "Alt");
    await call(channel, "PUT", `/alerts/${String(other.id)}`, { name: "Neu", doc: other.doc, ...identity(other) });
    seqs.push(await lastSeq(channel));
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { queue_max: 7, expected_revision: revision });
    seqs.push(await lastSeq(channel));
    const { plan_id } = await check(channel, seqs);
    const places = ["UPDATE ON media", "INSERT ON user_list", "INSERT ON list_member", "INSERT ON counter", "INSERT ON alert", "UPDATE ON alert",
      "INSERT ON rule", "UPDATE ON rule", "UPDATE ON kv WHEN NEW.key = 'config'", "UPDATE ON kv WHEN NEW.key = 'settings_revision'",
      "UPDATE ON kv WHEN NEW.key = 'counter_name_tombstones'", "UPDATE ON kv WHEN NEW.key = 'revision_high_water'", "INSERT ON change_entry",
      ...["media", "list", "counter", "alert", "rule", "settings"].map((kind) => `INSERT ON change_element WHEN NEW.element_kind = '${kind}'`)];
    const before = await snapshot(channel);
    for (const place of places) {
      await sql(channel, `CREATE TRIGGER abbruch BEFORE ${place} BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
      const response = await post(channel, { seqs, plan_id }).catch(() => null);
      if (response) {
        expect(response.status, place).toBe(500);
        await response.arrayBuffer();
      }
      await sql(channel, "DROP TRIGGER abbruch");
      expect(await snapshot(channel), place).toEqual(before);
    }
    expect((await call(channel, "POST", "/changes/restore", { seqs, plan_id })).restored).toBe(7);
    expect((await row(channel, "alert", records.alert as Json)).name).toBe("Tanz");
  });

  it("Änderung zwischen Prüfen und Anwenden: plan_changed mit neuem Plan, nichts verändert", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Eins");
    const changed = await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Zwei", doc: alert.doc, ...identity(alert) });
    const seqs = [await lastSeq(channel)];
    const { plan_id } = await check(channel, seqs);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Drei", doc: alert.doc, ...identity(changed) });
    const before = await snapshot(channel);
    const [status, body] = await refused(post(channel, { seqs, plan_id }));
    expect([status, body.error]).toEqual([409, "plan_changed"]);
    expect(body.plan).toEqual(await check(channel, seqs));
    expect(body.plan.elements[0].overwrites).toMatchObject({ actor: { login: channel.login } });
    expect(await snapshot(channel)).toEqual(before);
    await call(channel, "POST", "/changes/restore", { seqs, plan_id: body.plan.plan_id });
    expect((await row(channel, "alert", alert)).name).toBe("Eins");
  });

  it("zwei gleichzeitige Aufrufe: genau einer gewinnt", async () => {
    const channel = await addChannel();
    const { seqs } = await deletedGroup(channel);
    const last = await lastSeq(channel);
    const { plan_id } = await check(channel, seqs);
    const answers = await Promise.all([refused(post(channel, { seqs, plan_id })), refused(post(channel, { seqs, plan_id }))]);
    expect(answers.map(([status]) => status).sort()).toEqual([200, 409]);
    expect(answers.find(([status]) => status === 409)![1]).toMatchObject({ error: "plan_changed", plan: { applicable: false } });
    expect(await lastSeq(channel)).toBe(last + 1);
  });

  it("eine Wiederholung mit derselben operationId wendet nicht noch einmal an und bekommt dieselbe Antwort", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const rule = await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { event_type: "channel.chat.message", cooldown_s: 5 });
    const seqs = [await lastSeq(channel) - 1, await remove(channel, "/rules", rule)];
    const { plan, steps } = await planned(channel, { seqs }, "full");
    expect(steps.length).toBeGreaterThan(1);
    const { epoch } = await directory().touchUser(channel.id, channel.login);
    const input = { request: { seqs }, planId: plan.plan_id, chat: "full", operationId: crypto.randomUUID(),
      session: { uid: channel.id, epoch }, actor: { kind: "user", id: channel.id, login: channel.login, role: "owner" } };
    const first = await channel.rpc.applyRestore!(input) as Json;
    expect(first.status, first.json as string).toBe(200);
    const after = await snapshot(channel);
    expect(await channel.rpc.applyRestore!(input)).toEqual(first);
    expect(await snapshot(channel)).toEqual(after);
    expect(await counterValue(channel)).toBe(40);
    expect(await channel.rpc.applyRestore!({ ...input, session: { uid: channel.id, epoch: epoch + 1 } })).toEqual(
      { status: 403, json: JSON.stringify({ error: "forbidden" }) });
    expect(await channel.rpc.applyRestore!({ ...input, session: { uid: "71", epoch } })).toEqual(
      { status: 403, json: JSON.stringify({ error: "forbidden" }) });
  });

  it("lehnt Ungültiges, nicht Anwendbares und Abgelaufenes ab", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const created = await lastSeq(channel);
    const seq = await remove(channel, "/alerts", alert);
    for (const body of [{ seqs: [seq] }, { seqs: [seq], plan_id: 1 }, { plan_id: "x" }, { seqs: [seq], plan_id: "x", mehr: 1 }]) {
      expect(await refused(post(channel, body)), JSON.stringify(body)).toEqual([400, { error: "invalid_restore_request" }]);
    }
    const { plan_id: nothing } = await check(channel, [created]);
    const before = await snapshot(channel);
    expect(await refused(post(channel, { seqs: [created], plan_id: nothing }))).toEqual([409, { error: "restore_not_applicable" }]);
    const { plan_id } = await check(channel, [seq]);
    expect(await snapshot(channel)).toEqual(before);
    await sql(channel, "UPDATE change_entry SET expires_at = ?", Date.now() - 1);
    expect(await refused(post(channel, { seqs: [seq], plan_id }))).toEqual([409, { error: "plan_changed", plan: null }]);
  });

  it("volle Obergrenze: change_history_full, nichts geändert", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "A");
    const rule = await newRule(channel, [IGNORE]);
    const saved = await save(channel, rule, [play(alert)]);
    const seqs = [saved.seq as number];
    const { plan_id } = await check(channel, seqs);
    const entry = await insertEntry(channel);
    await insertElement(channel, entry, { kind: "alert", key: "voll", before: { a: 1 } });
    await sql(channel, "UPDATE change_element SET guarded = 1, state_bytes = ? WHERE seq = ?", CHANGE_STATE_LIMIT_BYTES, entry);
    for (const key of ["change_state_bytes", "change_guarded_bytes"]) {
      await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(CHANGE_STATE_LIMIT_BYTES));
    }
    const before = await snapshot(channel);
    // Going back takes the alert out of the rule, so the state that is overwritten is protected.
    expect(await refused(post(channel, { seqs, plan_id }))).toEqual([409, { error: "change_history_full" }]);
    expect(await snapshot(channel)).toEqual(before);
  });
});

describe("Berechtigung und Zustand des Kanals", () => {
  it("Rolle entzogen, während der Body gelesen wird: 403, nichts geändert", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const seqs = [await remove(channel, "/alerts", await newAlert(channel, "Tanz"))];
    const { plan_id } = await check(channel, seqs);
    const before = await snapshot(channel);
    const members = directory() as unknown as { removeMember(channelId: string, userId: string): Promise<string | null> };
    let revoked = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        revoked = await members.removeMember(channel.id, manager.id) !== null;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ seqs, plan_id })));
        controller.close();
      }
    }, { highWaterMark: 0 });
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/changes/restore`, { method: "POST", body,
      headers: { cookie: manager.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      duplex: "half" } as RequestInit), testEnv);
    expect(revoked).toBe(true);
    expect([response.status, await response.json()]).toEqual([403, { error: "forbidden" }]);
    expect(await snapshot(channel)).toEqual(before);
  });

  it("Rolle entzogen, während nach dem Chat-Platz gefragt wird: 403, nichts geändert, kein Platz belegt", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const rule = await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { event_type: "channel.chat.message", cooldown_s: 5 });
    const seqs = [await remove(channel, "/rules", rule)];
    await directory().releaseChatSlot(channel.id); // As the alarm does, which is off here.
    const { plan_id } = await check(channel, seqs);
    const before = await snapshot(channel);
    const real = DirectoryObject.prototype.chatSlotState;
    vi.spyOn(DirectoryObject.prototype, "chatSlotState").mockImplementation(function (this: DirectoryObject, id: string) {
      this.removeMember(channel.id, manager.id);
      return real.call(this, id);
    });
    expect(await refused(post(channel, { seqs, plan_id }, manager))).toEqual([403, { error: "forbidden" }]);
    vi.restoreAllMocks();
    expect(await snapshot(channel)).toEqual(before);
    expect(await directory().chatSlotState(channel.id)).toBe("available");
  });

  for (const method of ["authorize", "chatSlotState"] as const) it(`Verzeichnis nicht erreichbar (${method}): 503, nichts geändert`, async () => {
    const channel = await addChannel();
    const seqs = [await remove(channel, "/alerts", await newAlert(channel, "Tanz"))];
    const { plan_id } = await check(channel, seqs);
    const before = await snapshot(channel);
    // The Worker's own check at the start must still pass.
    const fail = async (): Promise<never> => { throw new Error("unreachable"); };
    if (method === "authorize") await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as { env: Json };
      object.env = { ...object.env, DIRECTORY: { getByName: () => ({ authorize: fail }) } };
    });
    else vi.spyOn(DirectoryObject.prototype, "chatSlotState").mockImplementation(() => { throw new Error("unreachable"); });
    expect(await refused(post(channel, { seqs, plan_id }))).toEqual([503, { error: "authorization_unavailable" }]);
    expect(await snapshot(channel)).toEqual(before);
  });

  it("Fremde dürfen nicht", async () => {
    const channel = await addChannel();
    const seqs = [await remove(channel, "/alerts", await newAlert(channel, "Tanz"))];
    const { plan_id } = await check(channel, seqs);
    const before = await snapshot(channel);
    const response = await post(channel, { seqs, plan_id }, await person(uniqueTwitchId(), "fremd"));
    expect(response.status).toBeGreaterThanOrEqual(400);
    await response.arrayBuffer();
    expect(await snapshot(channel)).toEqual(before);
  });

  it("nach einem Rückfall gesperrt wie das Löschen: 503, nichts geändert", async () => {
    const channel = await addChannel();
    const seqs = [await remove(channel, "/alerts", await newAlert(channel, "Tanz"))];
    const { plan_id } = await check(channel, seqs);
    await sql(channel, "UPDATE kv SET value = '18' WHERE key = 'schema_version'");
    const before = await snapshot(channel);
    expect(await refused(post(channel, { seqs, plan_id }))).toEqual([503, { error: "delete_locked" }]);
    expect(await snapshot(channel)).toEqual(before);
    await sql(channel, "UPDATE kv SET value = '17' WHERE key = 'schema_version'");
  });

  it("im gesperrten Kanal ist der Ablauf des Eintrags geplant", async () => {
    const channel = await addChannel();
    const seqs = [await remove(channel, "/alerts", await newAlert(channel, "Tanz"))];
    // Only the channel itself, so that the call still reaches it.
    await sql(channel, `INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{"suspended":true}')`);
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.deleteAlarmForTest!();
    await restore(channel, seqs);
    const { at } = await one(channel, "SELECT MIN(expires_at) AS at FROM change_entry");
    expect(await channel.rpc.getAlarmForTest!()).toBe(at);
  });
});

describe("Revisionen", () => {
  it("ein Editor mit jeder früheren Revision bekommt einen Konflikt, auch nach der Bereinigung", async () => {
    const channel = await addChannel();
    let alert = await newAlert(channel, "V1");
    let rule = await newRule(channel, [IGNORE], { name: "V1" });
    const list = await newList(channel, "V1");
    const update = async (name: string): Promise<void> => {
      alert = await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: alert.doc, ...identity(alert) });
      rule = await save(channel, rule, [IGNORE], { name });
      await call(channel, "PUT", `/lists/${String(list.id)}`, { name, ...identity(await row(channel, "user_list", list)) });
    };
    const removeAll = async (): Promise<number[]> => [await remove(channel, "/alerts", alert), await remove(channel, "/rules", rule),
      await remove(channel, "/lists", await row(channel, "user_list", list))];
    await update("V2");
    const early = await removeAll();
    await restore(channel, early);
    alert = await row(channel, "alert", alert);
    alert.doc = JSON.parse(alert.doc as string);
    rule = { ...await row(channel, "rule", rule) };
    for (const name of ["V3", "V4", "V5"]) await update(name);
    const newest = await removeAll();
    // Only the older entries are left, with an older state.
    await sql(channel, "DELETE FROM change_element WHERE seq IN (SELECT value FROM json_each(?))", JSON.stringify(newest));
    await sql(channel, "DELETE FROM change_entry WHERE seq IN (SELECT value FROM json_each(?))", JSON.stringify(newest));
    await restore(channel, early);
    const paths = [["/alerts", "alert", alert, { name: "Alt", doc: alert.doc }], ["/rules", "rule", rule, ruleBody([IGNORE])],
      ["/lists", "user_list", list, { name: "Alt" }]] as const;
    for (const [path, table, record, body] of paths) {
      const now = await row(channel, table, record);
      expect(now.name).toBe("V2");
      for (let revision = 1; revision < (now.revision as number); revision += 1) {
        const [status, answer] = await refused(send(channel, "PUT", `${path}/${String(now.id)}`,
          { ...body, expected_revision: revision, expected_record_id: now.record_id }));
        expect([status, answer.error], `${path} ${String(revision)}`).toEqual([409, "revision_conflict"]);
      }
      expect(now.revision).toBeGreaterThan(5);
    }
  });

  it("ebenso nach dem Überschreiben: jede geänderte Zeile hat ihre letzte Revision + 1", async () => {
    const channel = await addChannel();
    const seqs: number[] = [];
    const alert = await newAlert(channel, "A");
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "A2", doc: alert.doc, ...identity(alert) });
    seqs.push(await lastSeq(channel));
    const rules = [await newRule(channel, [IGNORE], { name: "R1" }), await newRule(channel, [IGNORE], { name: "R2" }), await newRule(channel, [IGNORE], { name: "R3" })];
    seqs.push((await save(channel, rules[0]!, [IGNORE], { name: "R1 neu" })).seq as number);
    const [named, filled] = [await newList(channel, "Eins"), await newList(channel, "Zwei")];
    await call(channel, "PUT", `/lists/${String(named.id)}`, { name: "Eins neu", ...identity(named) });
    seqs.push(await lastSeq(channel));
    await addMember(channel, filled, "71");
    seqs.push(await lastSeq(channel));
    const sorted = async (): Promise<Json> => {
      const rows = await order(channel);
      return { event_type: "channel.cheer", ids: rows.filter((item) => !item.is_fallback).map((item) => item.id as number).reverse(),
        expected_revisions: Object.fromEntries(rows.map((item) => [item.id, item.revision])),
        expected_record_ids: Object.fromEntries(rows.map((item) => [item.id, item.record_id])) };
    };
    await call(channel, "POST", "/rules/reorder", await sorted());
    seqs.push(await lastSeq(channel));
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { queue_max: 7, timezone: "Europe/Paris", expected_revision: revision });
    seqs.push(await lastSeq(channel));

    const before = { alert: await row(channel, "alert", alert), named: await row(channel, "user_list", named),
      filled: await row(channel, "user_list", filled), order: await order(channel), stale: await sorted() };
    await restore(channel, seqs);
    expect(await row(channel, "alert", alert)).toMatchObject({ name: "A", revision: before.alert.revision + 1 });
    expect(await row(channel, "user_list", named)).toMatchObject({ name: "Eins", revision: before.named.revision + 1 });
    expect(await row(channel, "user_list", filled)).toMatchObject({ revision: before.filled.revision + 1 });
    expect(await sql(channel, "SELECT * FROM list_member WHERE list_id = ?", filled.id as number)).toEqual([]);
    expect((await call(channel, "GET", "/config")).revision).toBe((revision as number) + 2);
    const after = await order(channel);
    expect(after.slice(-1)[0]!.is_fallback).toBe(1);
    expect(after.map((item) => item.position as number)).toEqual(after.map((_item, index) => index));
    for (const item of after) {
      const old = before.order.find((candidate) => candidate.record_id === item.record_id)!;
      const isChanged = old.position !== item.position || old.name !== item.name;
      expect(item.revision, String(item.name)).toBe((old.revision as number) + (isChanged ? 1 : 0));
    }
    expect((await refused(send(channel, "POST", "/rules/reorder", before.stale)))[0]).toBe(409);
  });

  it("Tauschen zwei Alerts und zwei Listen ihre Namen, geht es ohne Zusatz", async () => {
    const channel = await addChannel();
    const seqs: number[] = [];
    for (const [path, table, create] of [["/alerts", "alert", newAlert], ["/lists", "user_list", newList]] as const) {
      const [a, b] = [await create(channel, "A"), await create(channel, "B")];
      for (const [record, name] of [[a, "C"], [b, "A"], [a, "B"]] as const) {
        await call(channel, "PUT", `${path}/${String(record.id)}`, { name, doc: record.doc, ...identity(await row(channel, table, record)) });
        seqs.push(await lastSeq(channel));
      }
      expect((await row(channel, table, a)).name).toBe("B");
    }
    await restore(channel, seqs);
    for (const table of ["alert", "user_list"]) {
      expect((await sql(channel, `SELECT name FROM ${table} WHERE name IN ('A', 'B') ORDER BY id`)).map((item) => item.name as string)).toEqual(["A", "B"]);
    }
  });
});

describe("Einzelne Arten", () => {
  it("ein überschriebener Stand ist selbst zurückholbar", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Eins");
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Zwei", doc: alert.doc, ...identity(alert) });
    const seq = await lastSeq(channel);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Drei", doc: alert.doc, ...identity(await row(channel, "alert", alert)) });
    const back = await restore(channel, [seq]);
    expect((await row(channel, "alert", alert)).name).toBe("Eins");
    await restore(channel, [back.seq as number]);
    expect((await row(channel, "alert", alert)).name).toBe("Drei");
  });

  it("ein überschriebener Alert kommt mit abgeleitetem Anker am Video zurück, auch wenn das Video im Papierkorb liegt", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Tanz", clip);
    const doc = { ...alert.doc, tts: { ...alert.doc.tts, order: { announcement: "after", message: "after" } } };
    // As another version could have stored it: the anchors do not fit the order.
    await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify({ ...doc,
      layers: [{ ...doc.layers[0], start: "after_voice", end: "with_voice" }] }), alert.id as number);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Tanz", doc: { ...alert.doc, layers: [] }, ...identity(alert) });
    const seq = await lastSeq(channel);
    await call(channel, "DELETE", `/media/${String(clip)}`);
    expect(await restore(channel, [seq])).toMatchObject({ restored: 2 });
    const restored = await row(channel, "alert", alert);
    expect(JSON.parse(restored.doc as string)).toEqual(doc);
    expect(restored.revision).toBe((alert.revision as number) + 2);
  });

  it("Name und Zuschnitt eines Mediums kommen aus dem Papierkorb zurück, der überschriebene Name bleibt erhalten", async () => {
    const channel = await addChannel();
    const id = await video(channel, "alt.mp4");
    await call(channel, "PATCH", `/media/${String(id)}`, { name: "neu.mp4" });
    const renamed = await lastSeq(channel);
    await call(channel, "DELETE", `/media/${String(id)}`);
    const back = await restore(channel, [renamed, await lastSeq(channel)]);
    expect(await one(channel, "SELECT name, pending_deletion, trashed_at FROM media WHERE id = ?", id))
      .toEqual({ name: "alt.mp4", pending_deletion: 0, trashed_at: null });
    await restore(channel, [back.seq as number]);
    expect(await one(channel, "SELECT name, pending_deletion FROM media WHERE id = ?", id)).toEqual({ name: "neu.mp4", pending_deletion: 0 });
  });

  it("Stimme und Topfi-Einstellungen kommen zurück, die Folgen treten einmal ein", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true, embed: { x: 100 } });
    const { voice } = await call(channel, "GET", "/voices");
    await call(channel, "PUT", "/voices", { voice: GOOGLE_TTS_VOICES.find((name) => name !== voice) });
    const seqs = [await lastSeq(channel)];
    await call(channel, "PUT", "/topfi", { enabled: false, embed: { x: 900 } });
    seqs.push(await lastSeq(channel));
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: revision });
    seqs.push(await lastSeq(channel));
    const [version, generation] = [Number(await kv(channel, "topfi_overlay_config_version")), Number(await kv(channel, "topfi_switch_generation"))];
    expect((await restore(channel, seqs)).restored).toBe(3);
    expect((await call(channel, "GET", "/voices")).voice).toBe(voice);
    expect(JSON.parse((await kv(channel, "topfi"))!)).toMatchObject({ enabled: true, embed: { x: 100 }, scene_place: { scene: { w: 1920, h: 1080 } } });
    expect(Number(await kv(channel, "topfi_overlay_config_version"))).toBe(version + 1);
    expect(Number(await kv(channel, "topfi_switch_generation"))).toBe(generation + 1);
    expect((await call(channel, "GET", "/config")).revision).toBe((revision as number) + 2);
  });

  it("Topfi bekommt die Größe der Szene, die mit zurückkommt, auch wenn diese zuerst geändert wurde", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi", { embed: { x: 100 } });
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: revision });
    const seqs = [await lastSeq(channel)];
    await call(channel, "PUT", "/topfi", { embed: { x: 900 } });
    seqs.push(await lastSeq(channel));
    expect((await restore(channel, seqs)).restored).toBe(2);
    expect(JSON.parse((await kv(channel, "topfi"))!)).toMatchObject({ embed: { x: 100 }, scene_place: { scene: { w: 1920, h: 1080 } } });
  });

  it("mehrere Quellen eines Elements stehen am Eintrag, eine einzelne nur als source_seq", async () => {
    const channel = await addChannel();
    const [twice, once] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const seqs: number[] = [];
    for (const name of ["A2", "A3"]) {
      await call(channel, "PUT", `/alerts/${String(twice.id)}`, { name, doc: twice.doc, ...identity(await row(channel, "alert", twice)) });
      seqs.push(await lastSeq(channel));
    }
    await call(channel, "PUT", `/alerts/${String(once.id)}`, { name: "B2", doc: once.doc, ...identity(once) });
    const single = await lastSeq(channel);
    const list = await newList(channel);
    await addMember(channel, list, "71");
    const member = await lastSeq(channel);
    const deletion = await remove(channel, "/lists", await row(channel, "user_list", list));
    const { seq } = await restore(channel, [...seqs, single, member, deletion]);
    const written = new Map((await elements(channel, seq as number)).map((item) => [item.element_key as string, item]));
    const sources = (record: Json): unknown =>
      (JSON.parse(written.get(record.record_id as string)!.summary as string) as Json).source_seqs;
    expect(written.get(twice.record_id as string)!.source_seq).toBe(seqs[0]);
    expect(sources(twice)).toEqual(seqs);
    expect(sources(once)).toBeUndefined();
    expect(sources(list)).toEqual([member, deletion]);
  });

  it("Topfi ohne Zugangsdaten bleibt ausgeschaltet", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true, embed: { x: 100 } });
    await call(channel, "PUT", "/topfi", { enabled: false, embed: { x: 900 } });
    const seq = await lastSeq(channel);
    await call(channel, "DELETE", "/topfi/secrets");
    await restore(channel, [seq]);
    expect(JSON.parse((await kv(channel, "topfi"))!)).toMatchObject({ enabled: false, embed: { x: 100 } });
  });

  it("eine nie gespeicherte Einstellung fehlt danach wieder", async () => {
    const channel = await addChannel();
    const config = JSON.parse((await kv(channel, "config")) ?? "{}") as Json;
    delete config.queue_max;
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('config', ?), ('block_terms', 'null')", JSON.stringify(config));
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { queue_max: 7, block_terms: ["böse"], expected_revision: revision });
    await restore(channel, [await lastSeq(channel)]);
    expect(JSON.parse((await kv(channel, "config"))!)).toEqual(config);
    expect((await call(channel, "GET", "/config")).block_terms).toEqual([]);
  });

  it("Liste mit 5.000 Mitgliedern", async () => {
    const channel = await addChannel();
    const list = await newList(channel);
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 1001 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
      INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      SELECT CAST(i AS TEXT), ?, 'g' || i, 'G "' || i || '"', i FROM n`, list.id as number);
    const members = (): Promise<Json[]> => sql(channel, "SELECT user_id, login, display_name, added_at, typeof(user_id) AS type FROM list_member ORDER BY user_id");
    const before = await members();
    expect(before).toHaveLength(5_000);
    const seq = await remove(channel, "/lists", list);
    const back = await restore(channel, [seq]);
    expect(await members()).toEqual(before);
    // Going back to the empty list takes them all off again, and that is as protected as any deletion.
    const empty = await insertEntry(channel, { action: "update" });
    await insertElement(channel, empty, { kind: "list", key: list.record_id, after_print: "anders", before: { id: list.id,
      record_id: list.record_id, name: "Gäste", system: 0, revision: 1, members: [] } });
    const cleared = await restore(channel, [empty]);
    expect(await members()).toEqual([]);
    expect(await elements(channel, cleared.seq as number)).toMatchObject([{ guarded: 1, source_seq: empty }]);
    await restore(channel, [cleared.seq as number]);
    expect(await members()).toEqual(before);
    expect(back.restored).toBe(1);
  });

  it("von der Liste genommene Mitglieder stehen unter „Gelöschtes“ und kommen von dort zurück", async () => {
    const channel = await addChannel();
    const list = await newList(channel);
    await addMember(channel, list, "71");
    await call(channel, "PUT", `/lists/${String(list.id)}`, { name: "Freunde", ...identity(await row(channel, "user_list", list)) });
    const renamed = await lastSeq(channel);
    await addMember(channel, list, "72");
    const added = await lastSeq(channel);
    const members = async (): Promise<unknown[]> =>
      (await sql(channel, "SELECT user_id FROM list_member ORDER BY user_id")).map((member) => member.user_id);
    const deleted = async (query = ""): Promise<unknown[]> =>
      ((await call(channel, "GET", `/changes?deleted=1${query}`)).entries as Json[]).map((entry) => entry.seq);

    // Once as a change of the whole list, once as one of its members.
    for (const taken of [renamed, added]) {
      expect(await deleted()).toEqual([]);
      const { seq } = await restore(channel, [taken]);
      expect(await members()).toEqual(["71"]);
      expect([await deleted(), await deleted("&kind=list_members"), await deleted("&kind=rule")]).toEqual([[seq], [seq], []]);
      await restore(channel, [seq as number]);
      expect(await members()).toEqual(["71", "72"]);
    }
    expect(await deleted()).toEqual([]);
  });

  it("unter „Gelöschtes“ steht ein Zurückholen nur für die Mitglieder, die es selbst entfernt hat", async () => {
    const channel = await addChannel();
    const list = await newList(channel);
    await addMember(channel, list, "71");
    await call(channel, "PUT", `/lists/${String(list.id)}`, { name: "Freunde", ...identity(await row(channel, "user_list", list)) });
    const renamed = await lastSeq(channel);
    await addMember(channel, list, "72");
    await restore(channel, [renamed]);
    await addMember(channel, list, "72");
    // Goes without an entry, as while the channel runs on an older version.
    await sql(channel, "DELETE FROM list_member WHERE user_id = '71'");
    expect((await call(channel, "GET", "/changes?deleted=1")).entries).toEqual([]);
  });

  it("haben zwei auf der Liste denselben Login, steht nur unter „Gelöschtes“, wer wirklich entfernt wurde", async () => {
    const channel = await addChannel();
    const list = await newList(channel);
    await addMember(channel, list, "71");
    await call(channel, "PUT", `/lists/${String(list.id)}`, { name: "Freunde", ...identity(await row(channel, "user_list", list)) });
    const renamed = await lastSeq(channel);
    await addMember(channel, list, "72");
    await sql(channel, "UPDATE list_member SET login = 'g71' WHERE user_id = '72'");
    await restore(channel, [renamed]);
    await sql(channel, "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) SELECT '72', list_id, login, display_name, added_at FROM list_member WHERE user_id = '71'");
    await sql(channel, "DELETE FROM list_member WHERE user_id = '71'");
    expect((await call(channel, "GET", "/changes?deleted=1")).entries).toEqual([]);
  });

  it("Zähler addiert seit dem Zurücksetzen Gezähltes, dasselbe „Auf 0“ zählt nur einmal", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const seqs = [await lastSeq(channel)];
    await count(channel, 3);
    const { plan_id } = await check(channel, seqs);
    // Counting goes on between checking and applying.
    await count(channel, 5);
    const answers = await Promise.all([refused(post(channel, { seqs, plan_id })), refused(post(channel, { seqs, plan_id }))]);
    expect(answers.map(([status]) => status).sort()).toEqual([200, 409]);
    expect(await counterValue(channel)).toBe(45);
    const { seq } = answers.find(([status]) => status === 200)![1];
    const [element] = await elements(channel, seq as number);
    expect(element).toMatchObject({ element_kind: "counter", source_seq: seqs[0] });
    expect(JSON.parse(element!.summary as string)).toMatchObject({ source_seqs: seqs, value: 45 });
    const again = await check(channel, seqs);
    expect(again.applicable).toBe(false);
    expect(await refused(post(channel, { seqs, plan_id: again.plan_id }))).toEqual([409, { error: "restore_not_applicable" }]);
    // Taking the restore back leaves what was counted, and then the reset can be taken back again.
    await count(channel, 46);
    await restore(channel, [seq as number]);
    expect(await counterValue(channel)).toBe(6);
    await restore(channel, seqs);
    expect(await counterValue(channel)).toBe(46);
  });

  it("über den Umweg einer Rücknahme zählt eine Rücksetzung auch nicht noch einmal", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const reset = await lastSeq(channel);
    const first = (await restore(channel, [reset])).seq as number;
    const second = (await restore(channel, [first])).seq as number;
    const third = (await restore(channel, [reset])).seq as number;
    expect(await counterValue(channel)).toBe(40);
    // The first one would be in force again, and with it the reset taken back twice.
    expect((await check(channel, [second])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "state_lost" }] }]);
    await restore(channel, [third]);
    expect(await counterValue(channel)).toBe(0);
    await restore(channel, [second]);
    expect(await counterValue(channel)).toBe(40);
  });

  it("ist die Rücksetzung abgelaufen, bewegt ihre Rücknahme den Stand nicht mehr, der Name kommt trotzdem zurück", async () => {
    const channel = await addChannel();
    const reset = await resetCounter(channel);
    await call(channel, "PUT", "/counters/tore", { label: "Punkte", goal: null });
    const first = (await restore(channel, [reset, await lastSeq(channel)])).seq as number;
    const second = (await restore(channel, [first])).seq as number;
    await restore(channel, [reset]);
    await call(channel, "PUT", "/counters/tore", { label: "Siege", goal: null });
    await expireAll(channel, [reset, first]);
    const plan = await check(channel, [second]);
    expect(plan.elements).toMatchObject([{ status: "limited", issues: [{ code: "state_lost" }] }]);
    await restore(channel, [second]);
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Tore", value: 40 });
  });

  it("eine Umbenennung, die schon anders zurückgenommen ist, hält den Stand nicht auf", async () => {
    const channel = await addChannel();
    const reset = await resetCounter(channel);
    await call(channel, "PUT", "/counters/tore", { label: "Punkte", goal: null });
    const renamed = await lastSeq(channel);
    const first = (await restore(channel, [reset, renamed])).seq as number;
    const second = (await restore(channel, [first])).seq as number;
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Punkte", value: 0 });
    await restore(channel, [renamed]);
    await restore(channel, [second]);
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Tore", value: 40 });
    // The other way round, only the name is left to come back.
    const third = (await restore(channel, [first])).seq as number;
    await restore(channel, [reset]);
    await call(channel, "PUT", "/counters/tore", { label: "Siege", goal: null });
    await restore(channel, [third]);
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Tore", value: 40 });
  });

  it("ist von zwei zusammen zurückgenommenen Rücksetzungen eine schon zurück, bleibt der Stand", async () => {
    const channel = await addChannel();
    const early = await resetCounter(channel);
    await count(channel, 7);
    await call(channel, "POST", "/counters/tore/reset");
    const late = await lastSeq(channel);
    const both = (await restore(channel, [early, late])).seq as number;
    expect(await counterValue(channel)).toBe(47);
    const undone = (await restore(channel, [both])).seq as number;
    await restore(channel, [early]);
    expect(await counterValue(channel)).toBe(40);
    expect((await check(channel, [undone])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "state_lost" }] }]);
    await restore(channel, [late]);
    expect(await counterValue(channel)).toBe(47);
  });

  it("ein ersetzter Wert kommt über den Umweg einer Rücknahme auch nicht noch einmal", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 5);
    await call(channel, "POST", "/counters/tore/reset");
    const set = await lastSeq(channel);
    await sql(channel, "UPDATE change_entry SET action = 'set_value' WHERE seq = ?", set);
    await count(channel, 100);
    const first = (await restore(channel, [set])).seq as number;
    const second = (await restore(channel, [first])).seq as number;
    expect(await counterValue(channel)).toBe(100);
    await restore(channel, [set]);
    expect(await counterValue(channel)).toBe(5);
    expect((await check(channel, [second])).applicable).toBe(false);
  });

  it("ein gelöschter Zähler, dessen Löschung abgelaufen ist, bekommt den Stand vor dem Zurücksetzen nur einmal", async () => {
    const channel = await addChannel();
    const reset = await resetCounter(channel);
    await call(channel, "DELETE", "/counters/tore");
    await sql(channel, "DELETE FROM change_entry WHERE seq > ?", reset);
    await restore(channel, [reset]);
    expect(await counterValue(channel)).toBe(40);
  });

  // Resets, values set by hand, renames, restores and restores of restores. As long as nothing is old and everything is taken
  // back only once, the value is what was counted minus every reset in force. Whatever happens, it never is more than counted.
  it.each([1, 2, 3, 25, 29, 38, 82, 97].flatMap((seed) => [[seed, "einfach"], [seed, "verschränkt, mit Ablauf"]] as const))(
    "zufällige Rücknahmen, Folge %i: %s", async (seed, mode) => {
      const channel = await addChannel();
      await call(channel, "POST", "/counters", { label: "Tore" });
      const isSimple = mode === "einfach";
      let state = seed * 7_919;
      const random = (below: number): number => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
      };
      const resets = new Map<number, { amount: number; taken: boolean }>();
      /** For every restore the resets it took back (true) or put in force again (false). */
      const effects = new Map<number, Map<number, boolean>>();
      const undone = new Set<number>();
      const live: number[] = [];
      const log: string[] = [];
      let counted = 0;
      const expected = (): number => counted - [...resets.values()].reduce((sum, { amount, taken }) => sum + (taken ? 0 : amount), 0);
      const isFresh = (seq: number): boolean => resets.has(seq) ? !resets.get(seq)!.taken
        : !undone.has(seq) && [...effects.get(seq) ?? []].every(([reset, taken]) => resets.get(reset)!.taken === taken);
      for (let round = 0; round < 40; round += 1) {
        const kind = random(isSimple ? 6 : 9);
        const choice = isSimple ? live.filter(isFresh) : live;
        if (kind === 0) {
          const more = 1 + random(1_000);
          counted += more;
          await sql(channel, "UPDATE counter SET value = value + ?", more);
        } else if (kind === 1 || kind === 6) {
          const amount = await counterValue(channel);
          await call(channel, "POST", "/counters/tore/reset");
          const seq = await lastSeq(channel);
          resets.set(seq, { amount, taken: false });
          live.push(seq);
          if (kind === 6) await sql(channel, "UPDATE change_entry SET action = 'set_value' WHERE seq = ?", seq);
          log.push(`${kind === 6 ? "set" : "reset"} ${String(seq)}`);
        } else if (kind === 2) {
          await call(channel, "PUT", "/counters/tore", { label: `Tore ${String(round)}`, goal: null });
          const seq = await lastSeq(channel);
          effects.set(seq, new Map());
          if (!isSimple) live.push(seq);
        } else if (kind === 7 && live.length > 0) {
          const gone = live.splice(0, 1 + random(live.length)).filter((seq, index, all) => index === all.length - 1 || random(2) === 0);
          await expireAll(channel, gone);
          log.push(`expire ${gone.join(" ")}`);
        } else if (choice.length > 0) {
          const seqs = isSimple ? [choice[random(choice.length)]!]
            : [...new Set([0, 1, 2].slice(random(3)).map(() => choice[random(choice.length)]!))].sort((a, b) => a - b);
          const { plan_id, applicable } = await check(channel, seqs);
          log.push(`${applicable ? "restore" : "refused"} ${seqs.join(" ")}`);
          if (!applicable) {
            if (isSimple) expect(resets.get(seqs[0]!)?.amount ?? 0, log.join("; ")).toBe(0);
            continue;
          }
          const { seq } = await call(channel, "POST", "/changes/restore", { seqs, plan_id }) as { seq: number };
          const effect = new Map<number, boolean>(resets.has(seqs[0]!) ? [[seqs[0]!, true]]
            : [...effects.get(seqs[0]!) ?? []].map(([reset, taken]) => [reset, !taken]));
          for (const [reset, taken] of effect) resets.get(reset)!.taken = taken;
          effects.set(seq, effect);
          undone.add(seqs[0]!);
          live.push(seq);
        }
        const value = await counterValue(channel);
        if (isSimple) expect(value, log.join("; ")).toBe(expected());
        else expect(value, log.join("; ")).toBeLessThanOrEqual(counted);
      }
    });

  it("ein gesetzter Stand kommt über gemeinsame und einzelne Rücknahmen nicht wieder", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await call(channel, "PUT", "/counters/tore", { label: "Punkte", goal: null });
    const seqs = [await lastSeq(channel)];
    await call(channel, "POST", "/counters/tore/value", { value: 50, generation: 0 });
    seqs.push(await lastSeq(channel));
    await call(channel, "POST", "/counters/tore/reset");
    seqs.push(await lastSeq(channel));
    const first = (await restore(channel, seqs)).seq as number;
    const second = (await restore(channel, [first])).seq as number;
    expect(await counterValue(channel)).toBe(0);
    await restore(channel, [seqs[1]!]);
    await restore(channel, [second]);
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Tore", value: 0 });
  });

  it("eine Rücksetzung bringt keinen Stand zurück, der schon durch den älteren ersetzt ist", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 5);
    await call(channel, "POST", "/counters/tore/value", { value: 100, generation: 0 });
    const set = await lastSeq(channel);
    await call(channel, "POST", "/counters/tore/reset");
    const reset = await lastSeq(channel);
    await restore(channel, [set]);
    expect(await counterValue(channel)).toBe(5);
    expect((await check(channel, [reset])).applicable).toBe(false);
  });

  it("das Setzen vom größten auf den kleinsten Stand lässt sich hin und zurück holen", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, Number.MAX_SAFE_INTEGER);
    await call(channel, "POST", "/counters/tore/value", { value: Number.MIN_SAFE_INTEGER, generation: 0 });
    const first = (await restore(channel, [await lastSeq(channel)])).seq as number;
    expect(await counterValue(channel)).toBe(Number.MAX_SAFE_INTEGER);
    const second = (await restore(channel, [first])).seq as number;
    expect(await counterValue(channel)).toBe(Number.MIN_SAFE_INTEGER);
    await restore(channel, [second]);
    expect(await counterValue(channel)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("mit seiner Rücknahme zusammen gewählt bleibt eine Rücksetzung zurückgenommen", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const reset = await lastSeq(channel);
    const first = (await restore(channel, [reset])).seq as number;
    await call(channel, "PUT", "/counters/tore", { label: "Punkte", goal: null });
    const all = [reset, first, await lastSeq(channel)];
    const both = (await restore(channel, all)).seq as number;
    expect(await counterValue(channel)).toBe(40);
    await restore(channel, [both]);
    expect(await counterValue(channel)).toBe(40);
    expect((await check(channel, [reset])).applicable).toBe(false);
  });

  it("eine schon zurückgenommene Rücksetzung zählt nicht als noch einmal zurückgenommen", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const reset = await lastSeq(channel);
    const first = (await restore(channel, [reset])).seq as number;
    await call(channel, "PUT", "/counters/tore", { label: "Punkte", goal: null });
    const renamed = await lastSeq(channel);
    const { seq } = await restore(channel, [reset, renamed]);
    expect(await one(channel, "SELECT label, value FROM counter WHERE name = 'tore'")).toEqual({ label: "Tore", value: 40 });
    expect(JSON.parse((await elements(channel, seq as number))[0]!.summary as string)).toMatchObject({ source_seqs: [renamed], value: 40 });
    await restore(channel, [first]);
    expect(await counterValue(channel)).toBe(0);
    await restore(channel, [reset]);
    expect(await counterValue(channel)).toBe(40);
  });

  it("ein gesetzter Wert wird ersetzt, nicht addiert", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 40);
    await call(channel, "POST", "/counters/tore/reset");
    const seq = await lastSeq(channel);
    await sql(channel, "UPDATE change_entry SET action = 'set_value' WHERE seq = ?", seq);
    await count(channel, 3);
    await restore(channel, [seq]);
    expect(await counterValue(channel)).toBe(40);
  });

  it("ein Zähler bleibt beim Addieren eine sichere Ganzzahl", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/counters/tore", { label: "Tore", goal: null });
    await count(channel, Number.MAX_SAFE_INTEGER - 1);
    await call(channel, "POST", "/counters/tore/reset");
    const seq = await lastSeq(channel);
    await count(channel, 40);
    await restore(channel, [seq]);
    expect(await counterValue(channel)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("Position und „Sonst“ am Ende stimmen", async () => {
    const channel = await addChannel();
    const rules: Json[] = [];
    for (const name of ["R1", "R2", "R3"]) rules.push(await newRule(channel, [IGNORE], { name }));
    const before = await order(channel);
    const seqs: number[] = [];
    for (const rule of [rules[0]!, rules[2]!, rules[1]!]) seqs.push(await remove(channel, "/rules", await row(channel, "rule", rule)));
    await restore(channel, seqs);
    const after = await order(channel);
    expect(after.map((item) => [item.record_id, item.position])).toEqual(before.map((item) => [item.record_id, item.position]));
    expect(after.at(-1)!.is_fallback).toBe(1);
    // As when a rule is created: who only moves up keeps the revision.
    expect(after.at(-1)!.revision).toBe(before.at(-1)!.revision);
  });

  it("Tag 160: Alert und an Tag 0 entfernte Varianten kommen zurück", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const rule = await newRule(channel, [play(a, 70), play(b, 30, chat("Danke"))]);
    const pass = (days: number): Promise<Json[]> =>
      sql(channel, "UPDATE change_entry SET at = at - ?, expires_at = expires_at - ?", days * DAY, days * DAY);
    await save(channel, rule, [play(a, 100)]);
    await pass(80);
    const seq = await remove(channel, "/alerts", b);
    await pass(80);
    expect(await sql(channel, "SELECT seq FROM change_entry WHERE expires_at > ?", Date.now())).toHaveLength(2);
    await restore(channel, [seq]);
    expect(JSON.parse((await row(channel, "rule", rule)).choices as string)).toEqual([play(a, 70), play(b, 30, chat("Danke"))]);
  });
});

describe("Chat-Regeln", () => {
  const chatRule = (channel: Channel, name = "Gruß"): Promise<Json> => newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }],
    { name, event_type: "channel.chat.message", cooldown_s: 5 });

  it("mit bestätigtem Platz sofort aktiv", async () => {
    const channel = await addChannel();
    await chatRule(channel, "Bleibt");
    const rule = await chatRule(channel);
    const seq = await remove(channel, "/rules", rule);
    expect(await directory().chatSlotState(channel.id)).toBe("committed");
    expect(await restore(channel, [seq])).toMatchObject({ chat_rules: [{ record_id: rule.record_id, name: "Gruß", state: "active" }] });
    expect((await row(channel, "rule", rule)).enabled).toBe(1);
  });

  it("mit freiem Platz in derselben Antwort aktiv, der Platz ist belegt", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel);
    const seq = await remove(channel, "/rules", rule);
    await directory().releaseChatSlot(channel.id); // As the alarm does, which is off here.
    expect((await check(channel, [seq])).needs_chat_slot).toBe(true);
    expect((await restore(channel, [seq])).chat_rules).toEqual([{ record_id: rule.record_id, name: "Gruß", state: "active" }]);
    expect((await row(channel, "rule", rule)).enabled).toBe(1);
    expect(await directory().chatSlotState(channel.id)).toBe("committed");
  });

  it("alle Plätze belegt: ausgeschaltet mit Grund; war sie schon aus, ohne Grund", async () => {
    const channel = await addChannel();
    const [on, off] = [await chatRule(channel), await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }],
      { name: "Aus", event_type: "channel.chat.message", cooldown_s: 5, enabled: false })];
    const seqs = [await remove(channel, "/rules", on), await remove(channel, "/rules", off)];
    vi.spyOn(DirectoryObject.prototype, "chatSlotState").mockReturnValue("full");
    const { chat_rules: rules } = await restore(channel, seqs);
    expect(rules).toHaveLength(2);
    expect(rules).toEqual(expect.arrayContaining([{ record_id: on.record_id, name: "Gruß", state: "off", reason: "chat_slot_full" },
      { record_id: off.record_id, name: "Aus", state: "off" }]));
  });
});

describe("Nacharbeiten", () => {
  it("Chat-Regel, Zähler und Medium zusammen: jede Folge genau einmal, die Regel löst sofort aus", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    await call(channel, "POST", "/counters", { label: "Tore" });
    await count(channel, 42);
    const rule = await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { event_type: "channel.chat.message", cooldown_s: 5 });
    const seqs = [await remove(channel, "/rules", rule)];
    for (const path of ["/counters/tore", `/media/${String(clip)}`]) {
      await call(channel, "DELETE", path);
      seqs.push(await lastSeq(channel));
    }
    const say = async (id: string): Promise<Json | null> => {
      await channel.rpc.ingest!("channel.chat.message", "1", id, Date.now(),
        fixtureFor("channel.chat.message", { broadcasterId: channel.id, actorId: "71" }));
      return await channel.rpc.eventByMessageIdForTest!(id) as Json | null;
    };
    /** Reads through the cache of the object, as the scheduler does. */
    const dueAt = (): Promise<number | null> => runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
      nextChangeDueAt((instance as { changeContext(): ChangeContext }).changeContext(), Date.now()));
    const { trashed_at: trashedAt } = await one(channel, "SELECT trashed_at FROM media WHERE id = ?", clip);
    expect(await say("vorher")).toBeNull();
    expect(await dueAt()).toBe((trashedAt as number) + MEDIA_TRASH_RETENTION_MS);
    const revision = Number(await kv(channel, "chat_rule_revision"));
    const spies = await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as { broadcastCounter(counter: unknown): void; queueEventSubReconcile(): Promise<void> };
      return { counter: vi.spyOn(object, "broadcastCounter"), eventSub: vi.spyOn(object, "queueEventSubReconcile") };
    });

    expect(await restore(channel, seqs)).toMatchObject({ restored: 3, chat_rules: [{ record_id: rule.record_id, state: "active" }] });
    expect(spies.counter.mock.calls).toEqual([[expect.objectContaining({ name: "tore", value: 42 })]]);
    expect(spies.eventSub).toHaveBeenCalledTimes(1);
    expect(Number(await kv(channel, "chat_rule_revision"))).toBe(revision + 1);
    expect(await say("nachher")).toMatchObject({ rule_id: (await row(channel, "rule", rule)).id });
    expect(await dueAt()).toBe((await one(channel, "SELECT MIN(expires_at) AS at FROM change_entry")).at);
  });

  it("ein wartender Alert spielt den zurückgeholten Stand", async () => {
    const channel = await addChannel();
    const { messages } = await openOverlay(channel);
    const alert = await newAlert(channel, "Wartet");
    const rule = await newRule(channel, [play(alert)]);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Wartet", doc: { ...alert.doc as Json, volume: 0.3 }, ...identity(alert) });
    const seq = await lastSeq(channel);
    expect((await send(channel, "POST", "/test", { type: "channel.cheer", force_rule_id: rule.id })).status).toBe(202);
    await restore(channel, [seq]);
    expect(messages.filter((message) => message.t === "alert")).toEqual([]);
    await channel.rpc.processQueuedAlertForTest!();
    await vi.waitFor(() => expect(messages.filter((message) => message.t === "alert")).toHaveLength(1));
    const sent = JSON.stringify(messages.find((message) => message.t === "alert"));
    expect(sent).toContain('"volume":0.8');
    expect(sent).not.toContain('"volume":0.3');
  });

  it("eingeladener, noch nicht autorisierter Kanal: alles kommt zurück, eine Chat-Regel bleibt aus", async () => {
    const channel = await addChannel("invited");
    const alert = await newAlert(channel, "Tanz");
    const rule = await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }],
      { event_type: "channel.chat.message", cooldown_s: 5, enabled: false });
    // On from a time when the channel was active.
    await sql(channel, "UPDATE rule SET enabled = 1 WHERE record_id = ?", rule.record_id as string);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    expect(await restore(channel, seqs)).toMatchObject({ restored: 2,
      chat_rules: [{ record_id: rule.record_id, state: "off", reason: "chat_slot_full" }] });
    expect((await row(channel, "alert", alert)).name).toBe("Tanz");
    expect((await row(channel, "rule", rule)).enabled).toBe(0);
    expect((await directory().allChannels()).find((item) => item.channelId === channel.id)!.status).toBe("invited");
    expect(await channel.rpc.eventSubRetryForTest!()).toBeNull();
  });

  it("gesperrt, bevor ihn jemand geöffnet hat: Ein Super-Admin holt Liste und Medium zurück", async () => {
    const channel = await addChannel("added");
    const chief = await person("9001", "super_admin");
    const suspended = await handleRequest(new Request(`https://alertwerk.test/admin/channels/${channel.id}/suspend`, { method: "POST",
      body: JSON.stringify({ suspended: true }), headers: { cookie: chief.cookie, origin: "https://alertwerk.test",
        "content-type": "application/json" } }), testEnv);
    expect(suspended.status).toBe(200);
    expect(await kv(channel, "channel_id")).toBeNull();
    const list = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 }, chief);
    const seq = await remove(channel, "/lists", list, chief);
    const clip = await video(channel, "clip.mp4");
    await call(channel, "DELETE", `/media/${String(clip)}`, undefined, chief);
    expect(await kv(channel, "channel_id")).toBeNull();

    const { plan_id } = await call(channel, "POST", "/changes/restore/plan", { seqs: [seq] }, chief);
    const response = await post(channel, { seqs: [seq], plan_id }, chief);
    expect([response.status, await response.json()]).toMatchObject([200, { restored: 1 }]);
    expect((await row(channel, "user_list", list)).name).toBe("Gäste");
    expect((await send(channel, "POST", `/media/${String(clip)}/restore`, {}, chief)).status).toBe(200);
  });
});

it("ein laufender Alert spielt weiter, das Overlay bleibt verbunden", async () => {
  const channel = await addChannel();
  const { socket, messages, isClosed } = await openOverlay(channel);
  const alert = await newAlert(channel, "Läuft");
  const rule = await newRule(channel, [play(alert)]);
  await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Läuft neu", doc: alert.doc, ...identity(alert) });
  const seq = await lastSeq(channel);
  expect((await send(channel, "POST", "/test", { type: "channel.cheer", force_rule_id: rule.id })).status).toBe(202);
  await channel.rpc.processQueuedAlertForTest!();
  await vi.waitFor(() => expect(messages.filter((message) => message.t === "alert")).toHaveLength(1));
  const playing = messages.find((message) => message.t === "alert")!;
  socket.send(JSON.stringify({ t: "started", id: playing.id, delivery_id: playing.delivery_id }));
  const holder = (): Promise<Json[]> => sql(channel, "SELECT seq, status, delivery_id, deadline_at, render FROM event WHERE deadline_at IS NOT NULL");
  await vi.waitFor(async () => expect(await sql(channel, "SELECT 1 FROM event WHERE started_seen = 1")).toHaveLength(1));
  const before = await holder();
  expect(before).toHaveLength(1);
  const sent = messages.length;

  await restore(channel, [seq]);
  expect((await row(channel, "alert", alert)).name).toBe("Läuft");
  expect(await holder()).toEqual(before);
  expect(messages.slice(sent)).toEqual([]);
  expect([isClosed(), socket.readyState]).toEqual([false, WebSocket.OPEN]);
  socket.send(JSON.stringify({ t: "done", id: playing.id, delivery_id: playing.delivery_id, reason: "ok" }));
  await vi.waitFor(async () => expect(await holder()).toEqual([]));
});
