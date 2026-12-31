import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { ChangeContext } from "../../src/channel/changes/context";
import { trashMedia } from "../../src/channel/changes/trash";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { handleRequest } from "../../src/index";
import { CHANGE_PAGE_SIZE, RESTORE_ENTRY_LIMIT } from "../../src/shared/changes";
import { alertInFirstScene } from "./first-scene";
import { addChannel, addManager, call, chat, check, documentWith, identity, IGNORE, manageChannels, newAlert, newRule, openOverlay,
  person, play, remove, ruleBody, save, send, sql, testEnv, type Channel, type Json, type Person } from "./restore-fixtures";

// The case the change history was made for, from end to end: a manager deletes everything, the owner gets it back. Both only
// use the routes, as the dashboard does.

manageChannels();

const TIMEOUT = 60_000;
const DAY = 24 * 60 * 60 * 1_000;
const HOUR = DAY / 24;
/** Bits of the event for the rule with the variants; the other rules have 1, 2, 3 … */
const MIXED_BITS = 500;

/** `variants` are the choices of `mixed` as they were saved. */
interface Group { videos: Json[]; alerts: Json[]; singles: Json[]; mixed: Json; variants: Json[]; filler: Json }

const onlyBits = (bits: number): Json => ({ v: 1, all: [{ field: "twitch.bits", op: "eq", value: bits }] });
const mixedValues = { name: "Zufall", conditions: onlyBits(MIXED_BITS) };

/** The last byte tells one file from the other. */
const MP4 = [0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d];
const MP3 = [0x49, 0x44, 0x33, 4];

async function upload(channel: Channel, mime: string, name: string, bytes: number[], by: Person = channel): Promise<Json> {
  const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media`, { method: "POST",
    body: new Uint8Array(bytes), headers: { cookie: by.cookie, origin: "https://alertwerk.test", "content-type": mime,
      "content-length": String(bytes.length), "x-aw-name": name, "x-aw-duration-ms": "18000" } }), testEnv);
  expect(response.status, await response.clone().text()).toBe(201);
  return await response.json() as Json;
}

/** Every alert has its own video, sound, volume, animation and duration. */
function documentOf(index: number, video: number, sound: number): Json {
  const doc = documentWith(video);
  const enter = [{ type: "fade" }, { type: "scale" }, { type: "slide", from: "left" }, { type: "slide", from: "top" }][index % 4]!;
  return { ...doc, sound_media_id: sound, volume: (index + 1) / 100, duration: { mode: "media", min_ms: 2_000 + index * 10, max_ms: 20_000 + index * 10 },
    layers: [{ ...(doc.layers as Json[])[0], x: index, enter: { ...enter, delay_ms: index, duration_ms: 300 + index } }] };
}

async function buildGroup(channel: Channel, singleCount: number, variantCount: number): Promise<Group> {
  const filler = await newAlert(channel, "Unbeteiligt");
  const videos: Json[] = [];
  const alerts: Json[] = [];
  for (let index = 0; index < singleCount + variantCount; index += 1) {
    const video = await upload(channel, "video/mp4", `video-${String(index)}.mp4`, [...MP4, index]);
    if (index % 3 === 0) await call(channel, "PATCH", `/media/${String(video.id)}`, { trim_start_ms: 1_000, trim_end_ms: 9_000 + index });
    const sound = await upload(channel, "audio/mpeg", `ton-${String(index)}.mp3`, [...MP3, index]);
    videos.push(video);
    alerts.push(await alertInFirstScene(channel.id, await call(channel, "POST", "/alerts", { name: `Alert ${String(index)}`,
      expected_revision: 0, doc: documentOf(index, video.id as number, sound.id as number) })));
  }
  const share = Math.floor(100 / variantCount) - 1;
  const variants = alerts.slice(singleCount).map((alert, index) =>
    play(alert, index === 0 ? 100 - share * (variantCount - 1) : share, chat(`Text ${String(index)}`)));
  const singles: Json[] = [];
  let mixed: Json = {};
  for (const [index, alert] of alerts.slice(0, singleCount).entries()) {
    // In the middle, so that its place matters too.
    if (index === Math.floor(singleCount / 2)) mixed = await newRule(channel, variants, mixedValues);
    singles.push(await newRule(channel, [play(alert)], singleValues(index)));
  }
  return { videos, alerts, singles, mixed, variants, filler };
}

const singleValues = (index: number): Json => ({ name: `Regel ${String(index)}`, conditions: onlyBits(index + 1), cooldown_s: index,
  priority: index % 2, text_override: index % 4 === 0 ? `Danke ${String(index)}` : null });

/** Takes the variants out one by one. The last one gives way to „Ignorieren“, because a rule must do something. */
async function removeVariants(channel: Channel, group: Group, by: Person): Promise<void> {
  for (let left = group.variants.length - 1; left >= 0; left -= 1) {
    const rest = group.variants.slice(0, left).map((choice, index) => ({ ...choice, weight_pct: index === 0 ? 100 - (left - 1) : 1 }));
    group.mixed = await save(channel, group.mixed, left === 0 ? [IGNORE] : rest, mixedValues, by);
  }
}

async function deleteGroup(channel: Channel, group: Group, by: Person): Promise<void> {
  for (const rule of group.singles) await remove(channel, "/rules", rule, by);
  await removeVariants(channel, group, by);
  for (const alert of group.alerts) await remove(channel, "/alerts", alert, by);
  for (const video of group.videos) await call(channel, "DELETE", `/media/${String(video.id)}`, {}, by);
}

async function editFiller(channel: Channel, group: Group, volume: number, by: Person): Promise<number> {
  group.filler = await call(channel, "PUT", `/alerts/${String(group.filler.id)}`,
    { name: group.filler.name, doc: { ...group.filler.doc as Json, volume }, ...identity(group.filler) }, by);
  return (await call(channel, "GET", "/changes?limit=1")).entries[0].seq as number;
}

const sums = async (channel: Channel): Promise<Json> => (await sql(channel, `SELECT SUM(state_bytes) AS total,
  SUM(CASE WHEN guarded = 1 THEN state_bytes ELSE 0 END) AS guarded FROM change_element`))[0]!;

/** Leaves room for a few ordinary states only, instead of 100 MB. Lasts until the object starts anew. */
async function lowerLimit(channel: Channel): Promise<number> {
  const limit = ((await sums(channel)).guarded as number) + 5_000;
  await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
    const object = instance as { changeContext(): ChangeContext };
    const original = object.changeContext.bind(object);
    object.changeContext = () => ({ ...original(), stateLimitBytes: limit });
  });
  return limit;
}

/** Ordinary changes until the oldest one, `first`, has lost its state to newer ones. The filler is as before in the end. */
async function changeUntilCleanup(channel: Channel, group: Group, first: number, by: Person): Promise<void> {
  const limit = await lowerLimit(channel);
  const isLost = async (): Promise<boolean> => (await call(channel, "GET", `/changes/${String(first)}`)).state_lost as boolean;
  expect(await isLost()).toBe(false);
  let rounds = 0;
  while (!await isLost()) {
    rounds += 1;
    expect(rounds).toBeLessThan(30);
    await editFiller(channel, group, rounds / 100, by);
  }
  await editFiller(channel, group, 0.8, by);
  expect((await sums(channel)).total).toBeLessThanOrEqual(limit);
  expect(await sql(channel, "SELECT id FROM change_element WHERE guarded = 1 AND before IS NULL")).toEqual([]);
}

/** „Gelöschtes“, page by page to the end. */
async function deletedEntries(channel: Channel, by: Person = channel): Promise<Json[]> {
  const entries: Json[] = [];
  let cursor: string | null = null;
  do {
    const page: Json = await call(channel, "GET", `/changes?deleted=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      undefined, by);
    expect((page.entries as Json[]).length).toBeLessThanOrEqual(CHANGE_PAGE_SIZE);
    entries.push(...page.entries as Json[]);
    cursor = page.next_cursor as string | null;
    if (cursor === null) expect(page.deleted_count).toBe(entries.length);
  } while (cursor !== null);
  expect(new Set(entries.map((entry) => entry.seq)).size).toBe(entries.length);
  return entries;
}

const seqsOf = (entries: Json[]): number[] => entries.map((entry) => entry.seq as number);

/** Chooses everything under „Gelöschtes“, checks and confirms. */
async function restoreAllDeleted(channel: Channel, count: number, by: Person = channel): Promise<Json> {
  const entries = await deletedEntries(channel, by);
  expect(entries).toHaveLength(count);
  expect(entries.length).toBeLessThanOrEqual(RESTORE_ENTRY_LIMIT);
  expect(entries.every((entry) => entry.restorable)).toBe(true);
  const seqs = seqsOf(entries);
  const plan = await call(channel, "POST", "/changes/restore/plan", { seqs }, by);
  expect(plan).toMatchObject({ needs_choice: false, applicable: true, counts: { limited: 0, impossible: 0 } });
  await call(channel, "POST", "/changes/restore", { seqs, plan_id: plan.plan_id }, by);
  expect(await deletedEntries(channel, by)).toEqual([]);
  return plan;
}

const CHANGING = ["id", "revision", "updated_at"];
const without = (row: Json, names: string[]): Json => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));

/** Actions with the `record_id` of their alert instead of its number, which may mean another alert by now. */
function named(value: unknown, records: ReadonlyMap<number, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => named(item, records));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (key !== "alert_id") return [key, named(item, records)];
    const record = records.get(item as number);
    if (record === undefined) throw new Error("alert_reference_broken");
    return ["alert", record];
  }));
}

/** All alerts, rules and media, each by its lasting key, without what a restore may change. */
async function contents(channel: Channel): Promise<{ alerts: Json; rules: Json; media: Json }> {
  const alerts = await sql(channel, "SELECT * FROM alert ORDER BY record_id");
  const records = new Map(alerts.map((alert) => [alert.id as number, alert.record_id as string]));
  const rules = await sql(channel, "SELECT * FROM rule ORDER BY record_id");
  const parse = (text: unknown): unknown => JSON.parse(text as string);
  return {
    alerts: Object.fromEntries(alerts.map((alert) => [alert.record_id, { ...without(alert, CHANGING), doc: parse(alert.doc) }])),
    rules: Object.fromEntries(rules.map((rule) => [rule.record_id, { ...without(rule, CHANGING), conditions: parse(rule.conditions),
      always_actions: named(parse(rule.always_actions), records), choices: named(parse(rule.choices), records) }])),
    media: Object.fromEntries((await sql(channel, "SELECT * FROM media ORDER BY id")).map((medium) => [medium.id, medium]))
  };
}

const get = (path: string, by?: Person): Promise<Response> =>
  handleRequest(new Request(`https://alertwerk.test${path}`, by ? { headers: { cookie: by.cookie } } : {}), testEnv);

async function expectVideos(channel: Channel, videos: Json[], status: number, by: Person = channel): Promise<void> {
  for (const [index, video] of videos.entries()) {
    const response = await get(video.url as string, by);
    expect(response.status, String(video.name)).toBe(status);
    const body = [...new Uint8Array(await response.arrayBuffer())];
    if (status === 200) expect(body).toEqual([...MP4, index]);
  }
}

/** One test event for each rule and each variant: the overlay gets the scene of the right alert, and can load its video. */
async function expectPlays(channel: Channel, group: Group, by: Person = channel): Promise<void> {
  const { socket, messages } = await openOverlay(channel);
  const today = new Map((await sql(channel, "SELECT id, record_id FROM rule")).map((rule) => [rule.record_id, rule.id]));
  const names = new Map((await sql(channel, "SELECT id, name FROM alert")).map((alert) => [alert.id, alert.name]));
  const events = [...group.singles.map((rule, index) => ({ rule, body: { fields: { "twitch.bits": index + 1 } } })),
    ...group.variants.map((_variant, choice) => ({ rule: group.mixed, body: { fields: { "twitch.bits": MIXED_BITS }, force_choice: choice } }))];
  expect(events).toHaveLength(group.alerts.length);
  for (const [index, { rule, body }] of events.entries()) {
    const label = `Alert ${String(index)}`;
    const { message_id: id } = await call(channel, "POST", "/test", { type: "channel.cheer", ...body }, by);
    const queued = await channel.rpc.eventByMessageIdForTest!(id) as Json;
    expect(queued, label).toMatchObject({ status: "queued", rule_id: today.get(rule.record_id) });
    const action = (JSON.parse(queued.plan as string).actions as Json[]).find((item) => item.type === "alert")!;
    expect(names.get(action.alert_id)).toBe(label);

    const before = messages.length;
    await channel.rpc.processQueuedAlertForTest!();
    const sent = (): Json | undefined => messages.slice(before).find((message) => message.t === "alert");
    await vi.waitFor(() => expect(sent(), label).toBeDefined());
    const alert = sent()!;
    const layer = (alert.scene.layers as Json[]).find((item) => item.type === "video")!;
    const file = await get(layer.media.url as string);
    expect(file.status, label).toBe(200);
    expect([...new Uint8Array(await file.arrayBuffer())], label).toEqual([...MP4, index]);
    for (const t of ["started", "done"]) {
      socket.send(JSON.stringify({ t, id: alert.id, delivery_id: alert.delivery_id, ...(t === "done" ? { reason: "ok" } : {}) }));
    }
    await vi.waitFor(async () => expect(await channel.rpc.eventByMessageIdForTest!(id)).toMatchObject({ status: "done" }));
  }
}

/** Saving with these revisions, as an editor does that was opened back then, is refused and changes nothing. */
async function expectConflicts(channel: Channel, path: string, id: unknown, record: Json, body: Json, revisions: number[],
  error = "revision_conflict"): Promise<void> {
  for (const revision of revisions) {
    const response = await send(channel, "PUT", `${path}/${String(id)}`,
      { ...body, expected_revision: revision, expected_record_id: record.record_id });
    expect([response.status, (await response.json() as Json).error], `${path} ${String(record.name)} ${String(revision)}`)
      .toEqual([409, error]);
  }
}

/** All tests go on in the time of the channel, so nobody has to wait for the days. Sessions from before are over then. */
async function later(channel: Channel, days: number): Promise<Channel> {
  const { now } = Date;
  const shift = days * DAY;
  vi.spyOn(Date, "now").mockImplementation(() => now.call(Date) + shift);
  return { ...channel, ...await person(channel.id, channel.login) };
}

/** What the alarm does for the history, without its calls to Twitch, until nothing is due any more. */
async function cleanUp(channel: Channel): Promise<void> {
  const due = (): Promise<Json[]> => sql(channel, "SELECT id FROM media WHERE pending_deletion = 1 AND COALESCE(trashed_at, 0) <= ?",
    Date.now() - 30 * DAY);
  let runs = 0;
  do {
    runs += 1;
    expect(runs).toBeLessThan(20);
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      (instance as { cleanUpChanges(now: number): void }).cleanUpChanges(Date.now());
    });
    await channel.rpc.drainBackgroundWorkForTest!();
  } while ((await due()).length > 0);
}

const videoFiles = async (channel: Channel): Promise<number> =>
  (await env.MEDIA.list({ prefix: `c/${channel.id}/`, include: ["httpMetadata"] })).objects
    .filter((object) => object.httpMetadata?.contentType === "video/mp4").length;

describe("Anlassfall", () => {
  it("K1: 30 Alerts, 21 Regeln und 30 Videos kommen nach der Bereinigung inhaltsgleich zurück und spielen", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const group = await buildGroup(channel, 20, 10);
    const first = await editFiller(channel, group, 0.5, manager);
    await editFiller(channel, group, 0.8, manager);
    const before = await contents(channel);
    expect(Object.keys(before.alerts).length).toBeGreaterThanOrEqual(31);

    await deleteGroup(channel, group, manager);
    await expectVideos(channel, group.videos, 404);
    await changeUntilCleanup(channel, group, first, manager);
    const entries = await deletedEntries(channel);
    expect(entries.every((entry) => entry.actor.id === manager.id && entry.actor.role === "manager")).toBe(true);

    const plan = await restoreAllDeleted(channel, 80);
    // The rule with the variants was never deleted. It comes along with its alerts.
    expect(plan.counts.full).toBe(81);
    expect(plan.related).toMatchObject([{ record_id: group.mixed.record_id, state: "unchanged", mode: "replace" }]);
    expect(await contents(channel)).toEqual(before);
    await expectVideos(channel, group.videos, 200);
    await expectPlays(channel, group);
  }, TIMEOUT);

  it("K2: fünf neue Alerts auf alten IDs bleiben, wie sie sind, und keine Regel zeigt auf sie", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const group = await buildGroup(channel, 20, 10);
    const first = await editFiller(channel, group, 0.5, manager);
    await editFiller(channel, group, 0.8, manager);
    const before = await contents(channel);
    await deleteGroup(channel, group, manager);
    await changeUntilCleanup(channel, group, first, manager);

    const added: Json[] = [];
    for (let index = 0; index < 5; index += 1) added.push(await newAlert(channel, `Neu ${String(index)}`));
    const oldIds = group.alerts.map((alert) => alert.id as number);
    expect(added.every((alert) => oldIds.includes(alert.id as number))).toBe(true);
    const keys = added.map((alert) => alert.record_id as string);
    const newRows = (): Promise<Json[]> => sql(channel, "SELECT * FROM alert WHERE record_id IN (SELECT value FROM json_each(?)) ORDER BY id",
      JSON.stringify(keys));
    const addedBefore = await newRows();
    expect(addedBefore).toHaveLength(5);

    await restoreAllDeleted(channel, 80);
    const after = await contents(channel);
    expect({ ...after, alerts: without(after.alerts, keys) }).toEqual(before);
    expect(await newRows()).toEqual(addedBefore);
    // An editor of an old alert. For five of them the number belongs to a new one now.
    const taken = new Set(added.map((alert) => alert.id as number));
    for (const alert of group.alerts) {
      await expectConflicts(channel, "/alerts", alert.id, alert, { name: "Alt", doc: alert.doc }, [alert.revision as number],
        taken.has(alert.id as number) ? "record_identity_conflict" : "revision_conflict");
    }
    expect(await newRows()).toEqual(addedBefore);
    await expectVideos(channel, group.videos, 200);
    await expectPlays(channel, group);
  }, TIMEOUT);

  it("K13: 31 Tage später fehlen nur die Videos, und jedes ist vor dem Bestätigen benannt", async () => {
    const now = await addChannel();
    const group = await buildGroup(now, 20, 10);
    const before = await contents(now);
    await deleteGroup(now, group, now);
    expect(await videoFiles(now)).toBe(30);

    const channel = await later(now, 31);
    const expectNamed = async (): Promise<Json> => {
      const entries = await deletedEntries(channel);
      expect(entries).toHaveLength(50);
      const plan = await check(channel, seqsOf(entries));
      expect(plan).toMatchObject({ needs_choice: false, applicable: true, counts: { full: 21, limited: 30, impossible: 0 } });
      for (const [index, alert] of group.alerts.entries()) {
        expect((plan.elements as Json[]).find((element) => element.key === alert.record_id)).toMatchObject({ status: "limited",
          issues: [{ code: "media_missing", name: `video-${String(index)}.mp4` }] });
      }
      return { seqs: seqsOf(entries), plan_id: plan.plan_id };
    };
    // The same whether the alarm has already removed the files or not.
    await expectNamed();
    await cleanUp(channel);
    expect(await videoFiles(channel)).toBe(0);
    await call(channel, "POST", "/changes/restore", await expectNamed());

    const after = await contents(channel);
    const lost = new Set(group.videos.map((video) => String(video.id)));
    expect(after.rules).toEqual(before.rules);
    expect(after.media).toEqual(without(before.media, [...lost]));
    const restored = new Set(group.alerts.map((alert) => alert.record_id as string));
    expect(after.alerts).toEqual(Object.fromEntries(Object.entries(before.alerts as Record<string, Json>).map(([key, alert]) =>
      [key, restored.has(key) ? { ...alert, doc: { ...alert.doc as Json, layers: [] } } : alert])));
  }, TIMEOUT);

  it("K13: nach 91 Tagen ist nichts mehr sichtbar, und die Dateien sind weg", async () => {
    const now = await addChannel();
    const group = await buildGroup(now, 4, 3);
    await deleteGroup(now, group, now);
    const seqs = seqsOf(await deletedEntries(now));
    expect(seqs).toHaveLength(18);
    const all = (await call(now, "GET", "/changes?limit=100")).entries as Json[];

    const channel = await later(now, 91);
    const expectNothing = async (): Promise<void> => {
      expect(await deletedEntries(channel)).toEqual([]);
      expect((await call(channel, "GET", "/media/trash")).media).toEqual([]);
      const visible = (await call(channel, "GET", "/changes?limit=100")).entries as Json[];
      expect(visible.filter((entry) => all.some((old) => old.seq === entry.seq))).toEqual([]);
      const response = await send(channel, "POST", "/changes/restore/plan", { seqs });
      expect([response.status, await response.json()]).toEqual([404, { error: "change_not_found" }]);
    };
    await expectNothing();
    await cleanUp(channel);
    await expectNothing();
    expect(await videoFiles(channel)).toBe(0);
    expect(await sql(channel, "SELECT seq FROM change_entry WHERE seq <= ?", Math.max(...seqsOf(all)))).toEqual([]);
    expect(await sql(channel, "SELECT id FROM change_element WHERE before IS NOT NULL")).toEqual([]);
  }, TIMEOUT);
});

describe("Doppelte Variante", () => {
  async function twice(channel: Channel): Promise<{ a: Json; b: Json; rule: Json; original: Json[] }> {
    await call(channel, "POST", "/counters", { label: "Tore" });
    const [a, b] = [await newAlert(channel, "Doppelt"), await newAlert(channel, "Einmal")];
    const original = [play(a, 30, chat("Danke")), play(a, 20, { type: "counter", counter: "tore", delta: 1 }), play(b, 50)];
    return { a, b, rule: await newRule(channel, original), original };
  }

  it("K4: beide Varianten desselben Alerts sind mit Gewicht und Aktionen wieder da", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const { a, b, original, ...created } = await twice(channel);
    const before = await contents(channel);
    let { rule } = created;
    rule = await save(channel, rule, [{ ...original[1], weight_pct: 29 }, play(b, 71)], {}, manager);
    await save(channel, rule, [play(b)], {}, manager);
    await remove(channel, "/alerts", a, manager);
    const plan = await restoreAllDeleted(channel, 1);
    expect(plan.related[0].variants.map((variant: Json) => variant.weight_pct as number).sort()).toEqual([29, 30]);
    expect(await contents(channel)).toEqual(before);
  });

  it("K4: vor dem Entfernen geänderte Zusatzaktionen verlangen die Wahl der Fassung", async () => {
    const channel = await addChannel();
    const { a, b, original, ...created } = await twice(channel);
    let { rule } = created;
    rule = await save(channel, rule, [play(a, 30, chat("Neu")), original[1]!, original[2]!]);
    rule = await save(channel, rule, [original[1]!, play(b, 80)]);
    await save(channel, rule, [play(b)]);
    await remove(channel, "/alerts", a);

    const seqs = seqsOf(await deletedEntries(channel));
    const open = await check(channel, seqs);
    expect(open).toMatchObject({ needs_choice: true, applicable: false });
    const refused = await send(channel, "POST", "/changes/restore", { seqs, plan_id: open.plan_id });
    expect([refused.status, await refused.json()]).toEqual([409, { error: "restore_not_applicable" }]);
    const versions = (open.related[0].variants as Json[]).filter((variant) => variant.actions[1].type === "chat_reply");
    expect(versions.map((version) => version.actions[1].text as string)).toEqual(["Neu", "Danke"]);
    const request = { seqs, rules: [{ record_id: rule.record_id, mode: "insert",
      versions: [{ seq: versions[1]!.seq, index: versions[1]!.index }] }] };
    const chosen = await call(channel, "POST", "/changes/restore/plan", request);
    expect(chosen).toMatchObject({ needs_choice: false, applicable: true });
    await call(channel, "POST", "/changes/restore", { ...request, plan_id: chosen.plan_id });
    const [row] = await sql(channel, "SELECT choices FROM rule WHERE record_id = ?", rule.record_id as string);
    const choices = JSON.parse(row!.choices as string) as Json[];
    expect(choices.map((choice) => choice.actions as unknown)).toEqual(original.map((choice) => choice.actions as unknown));
    expect(choices.reduce((sum, choice) => sum + (choice.weight_pct as number), 0)).toBe(100);
    expect(choices[0]!.weight_pct).toBe(30);
  });
});

describe("Offener Editor", () => {
  it("K6: jede frühere Revision bekommt nach Löschen, Bereinigen und Zurückholen einen Konflikt, auch aus einem älteren Eintrag", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const group = await buildGroup(channel, 3, 3);
    const first = await editFiller(channel, group, 0.5, manager);
    const editAll = async (round: number): Promise<void> => {
      for (const [index, alert] of group.alerts.entries()) {
        group.alerts[index] = await call(channel, "PUT", `/alerts/${String(alert.id)}`,
          { name: alert.name, doc: { ...alert.doc as Json, volume: round / 10 }, ...identity(alert) });
      }
      for (const [index, rule] of group.singles.entries()) {
        group.singles[index] = await save(channel, rule, [play(group.alerts[index]!)], { ...singleValues(index), cooldown_s: 50 + round });
      }
    };
    /** Afterwards the group is as it is stored now. */
    const expectOldOnesRefused = async (): Promise<void> => {
      const stored = await contents(channel);
      const alerts = await sql(channel, "SELECT * FROM alert");
      const rules = await sql(channel, "SELECT * FROM rule");
      const find = (rows: Json[], record: Json): Json => rows.find((row) => row.record_id === record.record_id)!;
      const earlier = (row: Json): number[] => Array.from({ length: (row.revision as number) - 1 }, (_unused, index) => index + 1);
      for (const [index, alert] of group.alerts.entries()) {
        const row = find(alerts, alert);
        expect(row.revision).toBeGreaterThan(alert.revision as number);
        await expectConflicts(channel, "/alerts", row.id, row, { name: "Alt", doc: alert.doc }, earlier(row));
        group.alerts[index] = { ...row, doc: JSON.parse(row.doc as string) as Json };
      }
      for (const rule of [...group.singles, group.mixed]) {
        const row = find(rules, rule);
        expect(row.revision).toBeGreaterThan(rule.revision as number);
        await expectConflicts(channel, "/rules", row.id, row, ruleBody([IGNORE], { name: "Alt" }), earlier(row));
      }
      group.singles = group.singles.map((rule) => find(rules, rule));
      group.mixed = find(rules, group.mixed);
      expect(await contents(channel)).toEqual(stored);
    };

    await editAll(1);
    await editAll(2);
    await deleteGroup(channel, group, manager);
    await changeUntilCleanup(channel, group, first, manager);
    await restoreAllDeleted(channel, 15);
    await expectOldOnesRefused();

    // Back to a state from before the last changes, although the newest one is in the deletion.
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    await channel.rpc.suppressAlarmsForTest!(true);
    await editAll(3);
    const older = seqsOf((await call(channel, "GET", "/changes?limit=9")).entries as Json[]);
    await editAll(4);
    for (const rule of group.singles) await remove(channel, "/rules", rule, manager);
    // The rule with the variants keeps the others in use.
    for (const alert of group.alerts.slice(0, 3)) await remove(channel, "/alerts", alert, manager);
    // The rules were changed after that, so somebody has to say that this work may go.
    const open = await check(channel, older);
    expect(open).toMatchObject({ needs_choice: true, applicable: false });
    expect(open.related).toHaveLength(3);
    for (const rule of open.related as Json[]) expect(rule).toMatchObject({ state: "changed", mode: null, modes: ["replace", "skip"],
      last_change: { actor: { login: manager.login } } });
    const request = { seqs: older, rules: group.singles.map((rule) => ({ record_id: rule.record_id, mode: "replace" })) };
    const plan = await call(channel, "POST", "/changes/restore/plan", request);
    expect(plan).toMatchObject({ needs_choice: false, applicable: true, counts: { full: 9, limited: 0, impossible: 0 } });
    await call(channel, "POST", "/changes/restore", { ...request, plan_id: plan.plan_id });
    const cooldowns = await sql(channel, "SELECT cooldown_s FROM rule WHERE name LIKE 'Regel %' ORDER BY name");
    expect(cooldowns.map((row) => row.cooldown_s as number)).toEqual([52, 52, 52]);
    group.mixed.revision = 0; // Not changed this time.
    await expectOldOnesRefused();
    // An editor opened now can save.
    await save(channel, group.singles[0]!, [IGNORE], singleValues(0));
  }, TIMEOUT);
});

describe("Rückfall", () => {
  const setSchemaVersion = (channel: Channel, version: number): Promise<unknown> =>
    sql(channel, "UPDATE kv SET value = ? WHERE key = 'schema_version'", String(version));
  const restart = async (channel: Channel): Promise<void> => {
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    await channel.rpc.suppressAlarmsForTest!(true);
  };

  it("K8: im Rückfall gelöschtes Video ohne Verweis und danach gelöschter Alert samt Verknüpfung kommen zurück", async () => {
    const channel = await addChannel();
    await channel.rpc.prepareSchema16ForTest!();
    await restart(channel);
    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: String(SCHEMA_VERSION) }]);
    const video = await upload(channel, "video/mp4", "ohne-verweis.mp4", [...MP4, 0]);
    const [a, b] = [await newAlert(channel, "Bleibt"), await newAlert(channel, "Bleibt auch")];
    let rule = await newRule(channel, [play(a, 60, chat("Danke")), play(b, 40)]);
    const before = await contents(channel);
    await expectVideos(channel, [video], 200);

    // The version before this one knows this schema only as a later one. It deletes a medium like this and without an entry.
    const deletedAt = Date.now() - 50 * HOUR;
    await setSchemaVersion(channel, SCHEMA_VERSION + 1);
    try {
      await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
        trashMedia((instance as { changeContext(): ChangeContext }).changeContext(), video.id as number, deletedAt);
      });
      for (const [method, path, body] of [["DELETE", `/alerts/${String(a.id)}`, identity(a)], ["DELETE", `/rules/${String(rule.id)}`, identity(rule)],
        ["PUT", `/rules/${String(rule.id)}`, { ...ruleBody([play(b)]), ...identity(rule) }]] as const) {
        const response = await send(channel, method, path, body);
        expect([response.status, await response.json()], `${method} ${path}`).toEqual([503, { error: "delete_locked" }]);
      }
    } finally { await setSchemaVersion(channel, SCHEMA_VERSION); }
    await restart(channel);

    await expectVideos(channel, [video], 404);
    expect(await deletedEntries(channel)).toMatchObject([{ at: deletedAt, action: "delete", reason: "fallback", restorable: true,
      actor: { kind: "unknown", id: null, login: null, role: null }, elements: [{ kind: "media", key: String(video.id), name: "ohne-verweis.mp4" }] }]);
    await restoreAllDeleted(channel, 1);
    await expectVideos(channel, [video], 200);
    // Alert, rule and reference were never gone.
    expect(await contents(channel)).toEqual(before);

    rule = await save(channel, rule, [play(b)]);
    await remove(channel, "/alerts", a);
    const plan = await restoreAllDeleted(channel, 1);
    expect(plan.related).toMatchObject([{ record_id: rule.record_id, mode: "replace" }]);
    expect(await contents(channel)).toEqual(before);
  });
});
