import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { widgetInFirstScene } from "./first-scene";
import { addChannel, call, check, codes, element, identity, lastSeq, manageChannels, newAlert, remove, send, sql, type Channel,
  type Json } from "./restore-fixtures";
import {
  hotWordsUnavailable, LOCAL_CHAT, SETTINGS, STORED_SETTINGS, placeWidget
} from "./widget-fixtures";

manageChannels();

const PLACE = { x: 10, y: -20.5, sw: 40 };

const newWidget = async (channel: Channel, name = "Wörter"): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "hot_words", name }));
/** Changes the widget and returns it with the entry of the change. */
/** A place in the first scene is saved as content of that scene, name and settings are a change of the widget. */
const change = async (channel: Channel, widget: Json, { place, ...patch }: Json): Promise<Json> => ({
  ...await (place ? placeWidget(channel, widget, "main", place as Json)
    : call(channel, "PUT", `/widgets/${String(widget.id)}`, { ...patch, ...identity(widget) })),
  seq: await lastSeq(channel)
});
const widgets = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/widgets")).widgets as Json[];
const stored = async (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget ORDER BY id");
const places = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_place ORDER BY widget_id, overlay");

async function restore(channel: Channel, seqs: number[], more: Json = {}): Promise<Json> {
  const { plan_id } = await check(channel, seqs, more);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id });
}

/** A widget next to the only one of its kind that a channel can have. */
async function insertWidget(channel: Channel, name: string, values: Json = {}): Promise<Json> {
  const { kind = "fixture", id = null } = values;
  return (await sql(channel, `INSERT INTO widget (id, record_id, kind, name, settings, updated_at) VALUES (?, ?, ?, ?, ?, 1)
    RETURNING *`, id as number | null, crypto.randomUUID(), kind as string, name, STORED_SETTINGS))[0]!;
}

/** Changes the stored state before the change `seq`. */
async function editState(channel: Channel, seq: number, patch: Json): Promise<void> {
  const [row] = await sql(channel, "SELECT id, before FROM change_element WHERE seq = ?", seq);
  await sql(channel, "UPDATE change_element SET before = ? WHERE id = ?",
    JSON.stringify({ ...JSON.parse(row!.before as string) as Json, ...patch }), row!.id as number);
}

const inChannel = <T>(channel: Channel, run: (instance: { notifyWidgets(): void }) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => run(instance as { notifyWidgets(): void }));
/** Counts from now on how often the overlays would be told about widgets. */
async function countNotices(channel: Channel): Promise<() => Promise<number>> {
  const calls = await inChannel(channel, (instance) => vi.spyOn(instance, "notifyWidgets").mock.calls);
  return () => Promise.resolve(calls.length);
}

describe("a deleted widget", () => {
  it("comes back with name, settings and places, and a revision nobody ever had", async () => {
    const channel = await addChannel();
    const renamed = await change(channel, await newWidget(channel), { name: "Runde" });
    const widget = await change(channel, renamed, { place: PLACE });
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, 'zweites', 1, 2, 3)", widget.id as number);
    const [before, placesBefore] = [await stored(channel), await places(channel)];
    const seq = await remove(channel, "/widgets", widget);
    const highWater = Number((await sql(channel, "SELECT value FROM kv WHERE key = 'revision_high_water'"))[0]!.value);
    expect(highWater).toBeGreaterThanOrEqual(widget.revision as number);

    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 1, limited: 0, impossible: 0 },
      elements: [{ kind: "widget", key: widget.record_id, name: "Runde", status: "full", issues: [] }] });
    const notices = await countNotices(channel);
    expect(await restore(channel, [seq])).toMatchObject({ restored: 1 });
    // It comes back hidden.
    expect(await notices()).toBe(0);

    expect(await stored(channel)).toEqual([{ ...before[0], revision: highWater + 1, updated_at: expect.any(Number) }]);
    expect(await places(channel)).toEqual(placesBefore);
    expect(await widgets(channel)).toMatchObject([{ name: "Runde", settings: SETTINGS, place: PLACE, live: null }]);
    expect(await sql(channel, `SELECT element_kind, element_key, before, source_seq FROM change_element WHERE seq = ?`, await lastSeq(channel)))
      .toEqual([{ element_kind: "widget", element_key: widget.record_id, before: null, source_seq: seq }]);
    expect((await check(channel, [seq])).applicable).toBe(false);
  });

  it("comes back outside of test mode, too", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const seq = await remove(channel, "/widgets", widget);
    await channel.rpc.setActionEnvironmentForTest!({ TEST_MODE: "0" });
    expect(await restore(channel, [seq])).toMatchObject({ restored: 1 });
    expect(await widgets(channel)).toMatchObject([{ record_id: widget.record_id, name: "Wörter", settings: SETTINGS }]);
  });

  it("is not overwritten by whoever still has it from before the deletion", async () => {
    const channel = await addChannel();
    const first = await newWidget(channel);
    const last = await change(channel, first, { place: PLACE });
    await restore(channel, [await remove(channel, "/widgets", last)]);
    const [now] = await widgets(channel);
    expect(now).toMatchObject({ id: last.id, record_id: last.record_id });
    for (const stale of [first, last]) {
      for (const [method, body] of [["PUT", { name: "Alt", ...identity(stale) }], ["DELETE", identity(stale)]] as const) {
        const response = await send(channel, method, `/widgets/${String(last.id)}`, body);
        expect([response.status, await response.json()], method).toEqual([409, { error: "revision_conflict", revision: now!.revision }]);
      }
    }
    expect(await widgets(channel)).toEqual([now]);
  });

  it("gets another id if its own is taken", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const seq = await remove(channel, "/widgets", widget);
    await insertWidget(channel, "Anderes", { id: widget.id });
    await restore(channel, [seq]);
    expect((await stored(channel)).map((row) => [row.id, row.name])).toEqual([[widget.id, "Anderes"], [Number(widget.id) + 1, "Wörter"]]);
    expect(await places(channel)).toMatchObject([{ widget_id: Number(widget.id) + 1, overlay: "main" }]);
  });

  it("gets a new name if somebody took its own", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const seq = await remove(channel, "/widgets", widget);
    await insertWidget(channel, "Wörter");
    const item = element(await check(channel, [seq]), widget.record_id as string);
    expect(item).toMatchObject({ status: "limited", new_name: expect.stringContaining("Wörter") });
    expect(codes(item)).toEqual(["name_taken"]);
    await restore(channel, [seq]);
    expect((await stored(channel)).map((row) => row.name).sort()).toEqual(["Wörter", item.new_name as string].sort());
  });

  it("cannot come back while there is another one of a single kind", async () => {
    const channel = await addChannel();
    const seq = await remove(channel, "/widgets", await newWidget(channel));
    const other = await newWidget(channel, "Neue Wörter");
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: false, counts: { impossible: 1 },
      elements: [{ kind: "widget", status: "impossible", issues: [{ code: "limit_reached", free: 0 }] }] });
    const notices = await countNotices(channel);
    const response = await send(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    expect([response.status, await response.json()]).toEqual([409, { error: "restore_not_applicable" }]);
    expect(await notices()).toBe(0);

    // Without the other one there is room again.
    await remove(channel, "/widgets", other);
    expect((await check(channel, [seq])).applicable).toBe(true);
  });

  it("of two of a single kind only one can come back", async () => {
    const channel = await addChannel();
    const first = await remove(channel, "/widgets", await newWidget(channel, "Eins"));
    const second = await remove(channel, "/widgets", await newWidget(channel, "Zwei"));
    const plan = await check(channel, [first, second]);
    expect((plan.elements as Json[]).map((item) => [item.name, item.status])).toEqual([["Zwei", "full"], ["Eins", "impossible"]]);
    expect(plan.applicable).toBe(false);
    expect((await check(channel, [second])).applicable).toBe(true);
  });

  it("cannot be the eleventh of text_image", async () => {
    const channel = await addChannel();
    const create = (name: string): Promise<Json> => call(channel, "POST", "/widgets", { kind: "text_image", name });
    const seq = await remove(channel, "/widgets", await create("Banner"));
    for (let index = 1; index <= 9; index += 1) await create(`Banner ${String(index)}`);
    expect((await check(channel, [seq])).applicable).toBe(true);
    await create("Banner 10");
    expect((await check(channel, [seq])).elements[0]).toMatchObject({ status: "impossible",
      issues: [{ code: "limit_reached", free: 0 }] });
  });

  it("cannot be number 21, and names the limit once", async () => {
    const channel = await addChannel();
    const seq = await remove(channel, "/widgets", await newWidget(channel));
    for (let index = 1; index <= 20; index += 1) {
      await insertWidget(channel, `Widget ${String(index)}`, index === 1 ? { kind: "hot_words" } : {});
    }
    const read = async (): Promise<Json> => (await check(channel, [seq])).elements[0] as Json;
    expect(await read()).toMatchObject({ status: "impossible", issues: [{ code: "limit_reached", free: 0 }] });
    await sql(channel, "DELETE FROM widget WHERE name = 'Widget 1'");
    expect(await read()).toMatchObject({ status: "full", issues: [] });
  });
});

describe("a change of a widget", () => {
  it("is taken back with places, and what is shown stays", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const renamed = await change(channel, widget, { name: "Umbenannt" });
    const changed = await change(channel, renamed, { place: PLACE });
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, 'zweites', 1, 2, 3)", widget.id as number);
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, 1, 2, 1, NULL)", widget.id as number);
    const notices = await countNotices(channel);
    await restore(channel, [renamed.seq as number, changed.seq as number]);
    expect(await notices()).toBe(1);
    expect(await widgets(channel)).toEqual([{ ...widget, revision: Number(changed.revision) + 1,
      shown_in: ["main"], live: { shown_at: 1, hide_at: 2, notice: null } }]);
    expect(await places(channel)).toEqual([{ widget_id: widget.id, overlay: "main", ...widget.place as Json }]);
  });

  it("does nothing if the widget is as it was", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const changed = await change(channel, widget, { name: "Umbenannt" });
    await change(channel, changed, { name: "Wörter" });
    expect(await check(channel, [changed.seq as number])).toMatchObject({ applicable: false, elements: [{ kind: "widget", status: "full" }] });
  });

  it("names a later change it overwrites", async () => {
    const channel = await addChannel();
    const changed = await change(channel, await newWidget(channel), { name: "Umbenannt" });
    await change(channel, changed, { place: PLACE });
    expect((await check(channel, [changed.seq as number])).elements[0]).toMatchObject({ overwrites: { actor: { login: channel.login } } });
  });

  it("lets two widgets swap their names, and records each with the name it had", async () => {
    const channel = await addChannel();
    const [a, b] = [await newWidget(channel, "A"), await insertWidget(channel, "B", { kind: "hot_words" })];
    const seqs: number[] = [];
    let first = await change(channel, a, { name: "Zwischen" });
    seqs.push(first.seq as number);
    const second = await change(channel, b, { name: "A" });
    seqs.push(second.seq as number);
    first = await change(channel, first, { name: "B" });
    seqs.push(first.seq as number);
    await restore(channel, seqs);
    expect((await stored(channel)).map((row) => [row.record_id, row.name])).toEqual([[a.record_id, "A"], [b.record_id, "B"]]);
    const entries = await sql(channel, "SELECT element_key, before FROM change_element WHERE seq = ?", await lastSeq(channel));
    expect(new Map(entries.map((row) => [row.element_key, (JSON.parse(row.before as string) as Json).name as string])))
      .toEqual(new Map([[a.record_id, "B"], [b.record_id, "A"]]));
  });
});

describe("a web page", () => {
  it("with several changes comes back but for its address, whichever of them changed it", async () => {
    const channel = await addChannel();
    const created = await call(channel, "POST", "/widgets", { kind: "web_page", name: "Seite", address: "https://widget.example/eins" });
    const moved = await change(channel, created, { place: PLACE });
    const addressed = await change(channel, moved, { address: "https://widget.example/zwei" });
    const renamed = await change(channel, addressed, { name: "Neu" });
    const seqs = [moved, addressed, renamed].map(({ seq }) => seq as number);
    expect(element(await check(channel, seqs), created.record_id as string))
      .toMatchObject({ status: "limited", issues: [{ code: "address_kept" }] });
    await restore(channel, seqs);
    expect((await widgets(channel))[0]).toMatchObject({ name: "Seite", place: created.place, address_host: "widget.example",
      address_revision: addressed.address_revision });
    // A selection without the change of the address says nothing about it.
    expect(element(await check(channel, [renamed.seq as number]), created.record_id as string)).toMatchObject({ status: "full", issues: [] });
  });
});

describe("a stored state that cannot be written again", () => {
  const cases: Array<[string, Json, string]> = [
    ["broken settings", { settings: "{" }, "corrupt"],
    ["places without the needed form", { places: [["main", 1, 2]] }, "corrupt"],
    ["settings of a later version", { settings: '{"v":2}' }, "old_format"],
    ["settings that are not allowed", { settings: JSON.stringify({ ...SETTINGS, v: 1, farbe: "rot" }) }, "old_format"],
    ["settings that are no object", { settings: "[]" }, "old_format"],
    ["an unknown kind", { kind: "fixture" }, "old_format"],
    ["an empty name", { name: "" }, "old_format"],
    ["a name that is too long", { name: "x".repeat(41) }, "old_format"],
    ["a place out of range", { places: [["main", 1, 2, 0]] }, "old_format"],
    ["two places on one overlay", { places: [["main", 1, 2, 3], ["main", 4, 5, 6]] }, "old_format"],
    ["more places than there ever were scenes", { places: Array.from({ length: 1_001 }, (_, index) => [`overlay-${String(index)}`, 1, 2, 3]) }, "old_format"],
    ["an overlay key that is too long", { places: [["main", 1, 2, 3], ["x".repeat(41), 1, 2, 3]] }, "old_format"]
  ];
  for (const [what, patch, code] of cases) {
    it(`is refused: ${what}`, async () => {
      const channel = await addChannel();
      const seq = await remove(channel, "/widgets", await newWidget(channel));
      await editState(channel, seq, patch);
      const plan = await check(channel, [seq]);
      expect(plan.applicable).toBe(false);
      expect(plan.elements).toMatchObject([{ kind: "widget", status: "impossible", issues: [{ code }] }]);
    });
  }

  it("is refused outside of test mode as long as its kind is not available", async () => {
    hotWordsUnavailable();
    const channel = await addChannel();
    const seq = await remove(channel, "/widgets", await newWidget(channel));
    await channel.rpc.setActionEnvironmentForTest!({ TEST_MODE: "0" });
    expect((await check(channel, [seq])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "not_restorable" }] }]);
  });

  it("but settings without a version are written with the one of today", async () => {
    const channel = await addChannel();
    const seq = await remove(channel, "/widgets", await newWidget(channel));
    await editState(channel, seq, { settings: JSON.stringify(SETTINGS) });
    await restore(channel, [seq]);
    expect((await stored(channel))[0]!.settings).toBe(STORED_SETTINGS);
  });
});

describe("the history", () => {
  it("calls the deletion of a widget restorable", async () => {
    const channel = await addChannel();
    await remove(channel, "/widgets", await newWidget(channel));
    const list = await call(channel, "GET", "/changes?kind=widget");
    expect((list.entries as Json[])[0]).toMatchObject({ action: "delete", restorable: true });
  });
});

describe("the overlays", () => {
  it("hear nothing of a restore without widgets, nor of a refused one, while a widget is shown", async () => {
    const channel = await addChannel();
    const alertSeq = await remove(channel, "/alerts", await newAlert(channel, "Tanz"));
    const widget = await change(channel, await newWidget(channel), { name: "Runde" });
    const widgetSeq = widget.seq as number;
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    const notices = await countNotices(channel);
    await restore(channel, [alertSeq]);
    expect(await notices()).toBe(0);
    const { plan_id } = await check(channel, [widgetSeq]);
    const refused = await send(channel, "POST", "/changes/restore", { seqs: [widgetSeq], plan_id: "0".repeat(String(plan_id).length) });
    expect(refused.status).toBe(409);
    await refused.arrayBuffer();
    expect(await notices()).toBe(0);
    await call(channel, "POST", "/changes/restore", { seqs: [widgetSeq], plan_id });
    expect(await notices()).toBe(1);
  });
});
