import { describe, expect, it } from "vitest";
import { connectRule, rulePrint, type RuleTargets } from "../../src/channel/changes/repair";
import { handleRequest } from "../../src/index";
import { person } from "./personal-media-fixtures";
import { addChannel, call, chat, check, element, insertElement, insertEntry, lastSeq, manageChannels, newAlert, newRule, planned,
  play, remove, save, sql, step, testEnv, video, type Channel, type Json } from "./restore-fixtures";

// Die Personentabelle einer Regel beim Zurückholen: Vorschau und Schreiben lösen gleich auf, die Bedingung bleibt immer.

manageChannels();

type Row = ReturnType<typeof person>;

const table = (people: Row[]): Json => ({ field: "twitch.user_id", op: "personal_media", value: { people } });
const TIER = { field: "twitch.tier", op: "eq", value: "1000" };
const sub = (people: Row[], values: Json = {}): Json =>
  ({ event_type: "alertwerk.sub", name: "Persönlich", conditions: { v: 1, all: [TIER, table(people)] }, ...values });
const THANKS = { weight_pct: 100, actions: [chat("Danke")] };

const ruleRow = async (channel: Channel, rule: Json): Promise<Json> =>
  (await sql(channel, "SELECT * FROM rule WHERE record_id = ?", rule.record_id as string))[0]!;
const conditionsOf = (columns: Json): Json[] => (JSON.parse(columns.conditions as string) as Json).all as Json[];
const stored = async (channel: Channel, rule: Json): Promise<Json[]> => conditionsOf(await ruleRow(channel, rule));

/** Legt ein Video in den Papierkorb. */
async function trash(channel: Channel, id: number): Promise<number> {
  await call(channel, "DELETE", `/media/${String(id)}`);
  return lastSeq(channel);
}

/** Löscht ein Video endgültig; seinen Namen kennt nur noch der Verlauf. */
async function purge(channel: Channel, id: number): Promise<void> {
  await trash(channel, id);
  await sql(channel, "DELETE FROM media WHERE id = ?", id);
}

const inTrash = async (channel: Channel, id: number): Promise<boolean> =>
  (await sql(channel, "SELECT pending_deletion FROM media WHERE id = ?", id))[0]!.pending_deletion === 1;

/** Prüft und wendet an wie das Dashboard. Die geschriebene Regel muss Spalte für Spalte die der Vorschau sein. */
async function restore(channel: Channel, rule: Json, seqs: number[], more: Json = {}): Promise<Json> {
  const preview = step(await planned(channel, { seqs, ...more }), rule.record_id as string).columns as Json;
  const plan = await check(channel, seqs, more);
  await call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id: plan.plan_id });
  expect(await ruleRow(channel, rule)).toMatchObject(preview);
  return plan;
}

describe("Gelöschte Regel mit Personentabelle", () => {
  it("kommt samt Tabelle zurück; vorhandene Videos sind kein Schritt", async () => {
    const channel = await addChannel();
    const [a, b] = [await video(channel, "a"), await video(channel, "b")];
    const people = [person("1001", [a, b]), person("1002", [b])];
    const rule = await newRule(channel, [THANKS], sub(people));
    const before = await ruleRow(channel, rule);
    const plan = await restore(channel, rule, [await remove(channel, "/rules", rule)]);
    expect(plan.elements).toMatchObject([{ kind: "rule", status: "full", issues: [] }]);
    expect((await ruleRow(channel, rule)).conditions).toBe(before.conditions);
  });

  it("holt ein Video aus dem Papierkorb mit, auch für Regel und Alert zusammen nur einmal", async () => {
    const channel = await addChannel();
    const [a, b] = [await video(channel, "a"), await video(channel, "b")];
    const alert = await newAlert(channel, "Tanz", a);
    const people = [person("1001", [a, b]), person("1002", [a])];
    const rule = await newRule(channel, [play(alert)], sub(people));
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    for (const id of [a, b]) await trash(channel, id);

    const internal = await planned(channel, { seqs: [seqs[0]] });
    expect(internal.steps.filter((item) => item.kind === "media")).toMatchObject(
      [a, b].map((id) => ({ key: String(id), untrash: true, values: null })));
    expect(internal.plan.elements.map((item) => [item.kind, item.required ?? false, item.status]))
      .toEqual([["alert", true, "full"], ["rule", false, "full"], ["media", true, "full"], ["media", true, "full"]]);

    await restore(channel, rule, [seqs[0]!]);
    expect(await stored(channel, rule)).toEqual([TIER, table(people)]);
    for (const id of [a, b]) expect(await inTrash(channel, id)).toBe(false);
  });

  it("lässt ein abgewähltes Video weg und im Papierkorb", async () => {
    const channel = await addChannel();
    const [a, b] = [await video(channel, "a"), await video(channel, "b")];
    const rule = await newRule(channel, [THANKS], sub([person("1001", [a, b]), person("1002", [a])]));
    const seqs = [await remove(channel, "/rules", rule), await trash(channel, a)];
    const plan = await restore(channel, rule, seqs, { exclude: [{ seq: seqs[1], kind: "media", key: String(a) }] });
    expect(plan.elements).toMatchObject([{ kind: "rule", status: "limited", issues: [{ code: "media_missing", name: "a" }] }]);
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", [b]), person("1002", [])])]);
    expect(await inTrash(channel, a)).toBe(true);
  });

  it("behält Bedingung, Personen und Schalter, wenn alle Videos endgültig fehlen, und nennt jedes einmal", async () => {
    const channel = await addChannel();
    const [a, b] = [await video(channel, "a"), await video(channel, "b")];
    const rule = await newRule(channel, [THANKS], sub([person("1001", [a, b]), person("1002", [b, a])]));
    const seq = await remove(channel, "/rules", rule);
    for (const id of [a, b]) await purge(channel, id);
    const plan = await restore(channel, rule, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { limited: 1, impossible: 0 } });
    expect(element(plan, rule.record_id as string).issues)
      .toEqual([{ code: "media_missing", name: "a" }, { code: "media_missing", name: "b" }]);
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", []), person("1002", [])])]);
    expect((await ruleRow(channel, rule)).enabled).toBe(1);
  });

  it("behält auch eine schon leere Tabelle", async () => {
    const channel = await addChannel();
    const rule = await newRule(channel, [THANKS], sub([]));
    const plan = await restore(channel, rule, [await remove(channel, "/rules", rule)]);
    expect(plan.elements).toMatchObject([{ status: "full" }]);
    expect(await stored(channel, rule)).toEqual([TIER, table([])]);
  });

  it("geschützter Stand: Papierkorb kommt mit, endgültig Fehlendes kehrt beim erneuten Lesen nicht zurück", async () => {
    const channel = await addChannel();
    const [kept, trashed, gone] = [await video(channel, "bleibt"), await video(channel, "korb"), await video(channel, "weg")];
    const rule = await newRule(channel, [THANKS], sub([person("1001", [gone, trashed]), person("1002", [gone]), person("1003", [kept])]));
    const seq = await remove(channel, "/rules", rule);
    await trash(channel, trashed);
    await purge(channel, gone);

    const internal = await planned(channel, { seqs: [seq] });
    // Die Spalten werden erst beim Schreiben aus dem Verlauf gelesen.
    expect(internal.lazy).toContain(`${rule.record_id as string}:columns`);
    const plan = await restore(channel, rule, [seq]);
    expect(plan.elements).toMatchObject([{ kind: "rule", status: "limited", issues: [{ code: "media_missing", name: "weg" }] },
      { kind: "media", key: String(trashed), status: "full", required: true }]);
    expect(await stored(channel, rule))
      .toEqual([TIER, table([person("1001", [trashed]), person("1002", []), person("1003", [kept])])]);
  });

  it("ein Medium, das kein Video ist, zählt wie fehlend", async () => {
    const channel = await addChannel();
    const [a, b] = [await video(channel, "a"), await video(channel, "b")];
    const rule = await newRule(channel, [THANKS], sub([person("1001", [a, b])]));
    const seq = await remove(channel, "/rules", rule);
    await sql(channel, "UPDATE media SET kind = 'image', mime = 'image/png' WHERE id = ?", a);
    const plan = await restore(channel, rule, [seq]);
    expect(plan.elements).toMatchObject([{ status: "limited", issues: [{ code: "media_missing", name: "a" }] }]);
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", [b])])]);
  });

  it("holt kein Video mit, wenn die Regel selbst nicht zurückkommen kann", async () => {
    const channel = await addChannel();
    const a = await video(channel, "a");
    const alert = await newAlert(channel, "Tanz");
    const rule = await newRule(channel, [play(alert)], sub([person("1001", [a])]));
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    await trash(channel, a);
    const internal = await planned(channel, { seqs, exclude: [{ seq: seqs[1], kind: "alert", key: alert.record_id }] });
    expect(internal.plan.elements).toMatchObject([{ kind: "rule", status: "impossible", issues: [{ code: "alert_missing" }] }]);
    expect(internal.steps).toEqual([]);
  });

  it.each([
    ["doppelte ID", (id: number) => ({ people: [person("1001", [id, id])] })],
    ["unlesbare Zeile", (id: number) => ({ people: [person("1001", [id]), "kaputt"] })],
    ["kein `people`", () => ({})]
  ])("räumt eine ungültige Tabelle nicht auf: %s", async (_name, value) => {
    const channel = await addChannel();
    const a = await video(channel, "a");
    const rule = await newRule(channel, [THANKS], sub([person("1001", [a])]));
    const { activation_state, activation_revision, activation_operation, ...before } = await ruleRow(channel, rule);
    await remove(channel, "/rules", rule);
    // Ohne das Video bliebe nach dem Aufräumen eine gültige, leere Zeile.
    await purge(channel, a);
    const seq = await insertEntry(channel);
    await insertElement(channel, seq, { kind: "rule", key: rule.record_id, name: "Persönlich",
      before: { ...before, activation_state, activation_revision, activation_operation,
        conditions: JSON.stringify({ v: 1, all: [{ ...table([]), value: value(a) }] }) } });
    expect(await check(channel, [seq])).toMatchObject({ applicable: false,
      elements: [{ kind: "rule", status: "impossible", issues: [{ code: "old_format" }] }] });
  });
});

describe("Regel, die es noch gibt", () => {
  it("bekommt die Zeilen ihrer früheren Fassung zurück", async () => {
    const channel = await addChannel();
    const [a, b, c] = [await video(channel, "a"), await video(channel, "b"), await video(channel, "c")];
    let rule = await newRule(channel, [THANKS], sub([person("1001", [a, b]), person("1002", [c])]));
    rule = await save(channel, rule, [THANKS], sub([person("1003", [c])]));
    await trash(channel, a);
    await purge(channel, b);
    const plan = await restore(channel, rule, [rule.seq as number]);
    expect(plan.elements).toMatchObject([{ kind: "rule", status: "limited", issues: [{ code: "media_missing", name: "b" }] },
      { kind: "media", key: String(a), required: true }]);
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", [a]), person("1002", [c])])]);
  });

  /** Regel mit zwei Alerts und Tabelle `old`; danach verliert sie die Variante von `Weg` und bekommt die Tabelle `today`. */
  async function relatedRule(channel: Channel): Promise<{ rule: Json; seq: number; ids: number[]; choices: Json[] }> {
    const ids = [await video(channel, "korb"), await video(channel, "weg"), await video(channel, "heute")];
    const [stays, goes] = [await newAlert(channel, "Bleibt"), await newAlert(channel, "Weg")];
    const choices = [play(stays, 60), play(goes, 40)];
    let rule = await newRule(channel, choices, sub([person("1001", [ids[0]!, ids[1]!])]));
    rule = await save(channel, rule, [play(stays)], sub([person("1001", [ids[0]!, ids[1]!])]));
    rule = await save(channel, rule, [play(stays)], sub([person("1002", [ids[2]!])]));
    const seq = await remove(channel, "/alerts", goes);
    await trash(channel, ids[0]!);
    await purge(channel, ids[1]!);
    return { rule, seq, ids, choices };
  }

  it("behält ihre heutige Tabelle, wenn ein zurückgeholter Alert nur seine Variante einfügt", async () => {
    const channel = await addChannel();
    const { rule, seq, ids, choices } = await relatedRule(channel);
    const plan = await restore(channel, rule, [seq]);
    expect(plan).toMatchObject({ related: [{ mode: "insert" }], counts: { limited: 0, impossible: 0 } });
    expect(JSON.parse((await ruleRow(channel, rule)).choices as string)).toEqual(choices);
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1002", [ids[2]!])])]);
    expect(await inTrash(channel, ids[0]!)).toBe(true);
  });

  it("wird mit dem Alert auf den geschützten Stand davor ersetzt, ohne das endgültig fehlende Video", async () => {
    const channel = await addChannel();
    const { rule, seq, ids } = await relatedRule(channel);
    const more = { rules: [{ record_id: rule.record_id, mode: "replace" }] };
    expect((await planned(channel, { seqs: [seq], ...more })).lazy).toContain(`${rule.record_id as string}:columns`);
    const plan = await restore(channel, rule, [seq], more);
    expect(element(plan, rule.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "media_missing", name: "weg" }] });
    expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", [ids[0]!])])]);
    expect(await inTrash(channel, ids[0]!)).toBe(false);
  });
});

it("ein zurückgeholter Import bringt die ersetzte Regel samt Tabelle zurück", async () => {
  const channel = await addChannel();
  const [trashed, gone] = [await video(channel, "korb"), await video(channel, "weg")];
  const rule = await newRule(channel, [THANKS], sub([person("1001", [trashed, gone]), person("1002", [gone])]));
  const admin = (path: string, body?: unknown): Promise<Response> => handleRequest(new Request(
    `https://alertwerk.test/admin/c/${channel.id}/${path}`, { headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN!}`,
      origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) }), testEnv);
  const exported = await (await admin("export")).json() as Json;
  exported.rules = (exported.rules as Json[]).filter((item) => item.name !== "Persönlich");
  const response = await admin("import", exported);
  expect(response.status, await response.text()).toBe(200);
  const seq = await lastSeq(channel);
  expect(await ruleRow(channel, rule)).toBeUndefined();
  await trash(channel, trashed);
  await purge(channel, gone);

  const plan = await restore(channel, rule, [seq], { remove_imported: [{ seq }] });
  expect(element(plan, rule.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "media_missing", name: "weg" }] });
  expect(element(plan, String(trashed))).toMatchObject({ status: "full", required: true });
  expect(await stored(channel, rule)).toEqual([TIER, table([person("1001", [trashed]), person("1002", [])])]);
});

describe("Stand einer Regel", () => {
  const row = (all: unknown[]): Json => ({ event_type: "alertwerk.sub", enabled: 1, name: "Regel", conditions: JSON.stringify({ v: 1, all }),
    text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0, is_fallback: 0, is_legacy_fallback: 0, include_gifts: 0,
    always_actions: "[]", choices: "[]", needs_remote: 0, tts_user_text: null });

  it("ohne Tabelle fragt nach keinem Medium und bleibt gleich", () => {
    const fail = (): never => { throw new Error("asked"); };
    const targets: RuleTargets = { alertId: fail, listId: fail, provideCounter: fail, counterName: fail, webhookExists: fail, provideMedia: fail };
    const before = row([TIER, { field: "twitch.user_id", op: "eq", value: "1001" }]);
    expect(connectRule(before, null, [], targets, { alert: fail, media: fail })).toEqual({ issues: [], row: before });
  });

  it("hat mit gleicher Tabelle denselben Fingerabdruck, mit anderen Videos einen anderen", () => {
    const { user_id, login, display_name, media_ids } = person("1001", [1, 2]);
    const print = (rows: unknown[]): string => rulePrint(row([table(rows as Row[])]), null);
    expect(print([{ media_ids, display_name, login, user_id }])).toBe(print([person("1001", [1, 2])]));
    expect(print([person("1001", [1])])).not.toBe(print([person("1001", [1, 2])]));
  });
});
