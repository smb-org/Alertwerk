import { describe, expect, it, vi } from "vitest";
import { widgetKindInfo } from "../../src/shared/widgets";
import { addChannel, call, check, codes, element, lastSeq, manageChannels, remove, send, sql, type Channel, type Json } from "./restore-fixtures";
import {
  addPlace, alarmAt, changeWidget, exported, exportOf, importInto, newWidget, openPage, PLACE, planAlarms, show, STORED_SETTINGS, stored, widgets, withoutReconciliation, placeWidget
} from "./widget-fixtures";

// Taking back an import with widgets: what it created goes, what it replaced comes back.

manageChannels();
withoutReconciliation();

const without = (seq: number): Json => ({ remove_imported: [{ seq }] });

/** Replaces all widgets by an import and returns its `seq`. */
async function importWidgets(channel: Channel, ...list: Json[]): Promise<number> {
  const { status, body } = await importInto(channel, { ...await exportOf(channel), widgets: list });
  expect(status, JSON.stringify(body)).toBe(200);
  return lastSeq(channel);
}

async function takeBack(channel: Channel, seq: number): Promise<Json> {
  const plan = await check(channel, [seq], without(seq));
  expect(plan.applicable, JSON.stringify(plan)).toBe(true);
  await call(channel, "POST", "/changes/restore", { seqs: [seq], ...without(seq), plan_id: plan.plan_id });
  return plan;
}

/** A channel with widget A, two places of it, and an import that replaced it with B of the same single kind. */
async function replaced(): Promise<{ channel: Channel; a: Json; before: Awaited<ReturnType<typeof stored>>; b: Json; seq: number }> {
  const channel = await addChannel();
  const a = await placeWidget(channel, await newWidget(channel, "A"), "main", PLACE);
  await addPlace(channel, a);
  await sql(channel, "UPDATE widget SET settings = ?", STORED_SETTINGS);
  const before = await stored(channel);
  const seq = await importWidgets(channel, exported({ name: "B", places: [{ overlay: "main", x: 0, y: 0, sw: 10 }] }));
  return { channel, a, before, b: (await widgets(channel))[0]!, seq };
}

describe("taking back an import", () => {
  it("removes its widget and brings back the replaced one of the same single kind", async () => {
    const { channel, a, before, b, seq } = await replaced();
    const plan = await takeBack(channel, seq);
    expect(plan.imported).toMatchObject([{ seq, kept: [] }]);
    expect(element(plan, a.record_id as string)).toMatchObject({ kind: "widget", name: "A", status: "full", issues: [] });

    expect(await stored(channel)).toEqual({ ...before, widget: [{ ...before.widget[0], revision: expect.any(Number), updated_at: expect.any(Number) }] });
    expect((await widgets(channel))[0]!.revision).toBeGreaterThan(b.revision as number);
    const seqNow = await lastSeq(channel);
    expect(await sql(channel, `SELECT element_key, before IS NOT NULL AS has_state, after_print IS NOT NULL AS is_there, source_seq
      FROM change_element WHERE seq = ? AND element_kind = 'widget' ORDER BY id`, seqNow)).toEqual([
      { element_key: b.record_id, has_state: 1, is_there: 0, source_seq: seq }, { element_key: a.record_id, has_state: 0, is_there: 1, source_seq: seq }]);
  });

  it("hides the imported widget, and the one that comes back with its id is not shown either", async () => {
    const { channel, a, b, seq } = await replaced();
    expect(b.id).toBe(a.id);
    await show(channel, b);
    const news = await openPage(channel);
    await takeBack(channel, seq);
    expect(await widgets(channel)).toMatchObject([{ id: a.id, name: "A", place: PLACE, live: null }]);
    expect((await stored(channel)).widget_live).toEqual([]);
    expect(await news()).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1920, h: 1080 }, items: [] }]);
  });

  it("leaves no place and nothing shown for the next widget with the same id", async () => {
    const channel = await addChannel();
    const seq = await importWidgets(channel, exported({ places: [{ overlay: "main", ...PLACE }, { overlay: "zweites", ...PLACE }] }));
    const [imported] = await widgets(channel);
    await show(channel, imported!);
    await takeBack(channel, seq);
    expect(await stored(channel)).toEqual({ widget: [], widget_place: [], widget_live: [] });
    const next = await newWidget(channel, "Neu");
    expect(next).toMatchObject({ id: imported!.id, live: null });
    expect(next.revision).toBeGreaterThan(imported!.revision as number);
    expect((await stored(channel)).widget_place).toHaveLength(1);
  });

  it("sends nothing if the imported widget is not shown", async () => {
    const { channel, seq } = await replaced();
    const news = await openPage(channel);
    await takeBack(channel, seq);
    expect(await news()).toEqual([]);
  });

  it("plans the alarm again without the widget that was shown", async () => {
    const { channel, b, seq } = await replaced();
    await planAlarms(channel);
    vi.spyOn(widgetKindInfo("hot_words")!, "hideAfterMs").mockReturnValue(30_000);
    await show(channel, b);
    const [live] = (await stored(channel)).widget_live;
    expect(await alarmAt(channel)).toBe(live!.hide_at);
    await takeBack(channel, seq);
    expect(await alarmAt(channel)).toBeGreaterThan(live!.hide_at as number);
  });

  it("keeps an imported widget that was renamed since, and has no room for the old one then", async () => {
    const { channel, a, b, seq } = await replaced();
    await changeWidget(channel, b, { name: "B2" });
    const before = await stored(channel);
    const plan = await check(channel, [seq], without(seq));
    expect(plan.imported).toMatchObject([{ seq, kept: [{ kind: "widget", name: "B2", reason: "changed" }] }]);
    const item = element(plan, a.record_id as string);
    expect(item.status).toBe("impossible");
    expect(codes(item)).toEqual(["limit_reached"]);
    expect(plan.applicable).toBe(false);
    const response = await send(channel, "POST", "/changes/restore", { seqs: [seq], ...without(seq), plan_id: plan.plan_id });
    expect([response.status, await response.json()]).toEqual([409, { error: "restore_not_applicable" }]);
    expect(await stored(channel)).toEqual(before);
  });

  it("keeps an imported widget that was moved since", async () => {
    const { channel, b, seq } = await replaced();
    await placeWidget(channel, b, "main", PLACE);
    expect((await check(channel, [seq], without(seq))).imported).toMatchObject([{ kept: [{ kind: "widget", name: "B", reason: "changed" }] }]);
  });

  it("works if the imported widget is deleted already", async () => {
    const { channel, b, seq } = await replaced();
    await remove(channel, "/widgets", b);
    await takeBack(channel, seq);
    expect(await widgets(channel)).toMatchObject([{ name: "A", place: PLACE }]);
  });

  it("without removing what it created has no room for the old widget", async () => {
    const { channel, a, seq } = await replaced();
    const plan = await check(channel, [seq]);
    expect(element(plan, a.record_id as string)).toMatchObject({ status: "impossible", issues: [{ code: "limit_reached", free: 0 }] });
  });

  it("counts an import of which only a changed widget is left, as it does for an alert", async () => {
    for (const what of ["widget", "alert"]) {
      const channel = await addChannel();
      const base: Json = { ...await exportOf(channel), counters: [{ name: "neu", label: "Neu", value: 1, goal: null }] };
      const importMore = async (more: Json): Promise<number> => {
        const { status, body } = await importInto(channel, { ...base, ...more });
        expect(status, JSON.stringify(body)).toBe(200);
        return lastSeq(channel);
      };
      const first = await importMore({});
      // The same counter again: it leaves no entry, so only what is left of this import tells of it.
      const second = await importMore(what === "widget" ? { widgets: [exported()] }
        : { alerts: [...base.alerts as Json[], { ...(base.alerts as Json[])[0], id: 900, name: "Importiert" }] });
      await sql(channel, `UPDATE ${what} SET name = 'Umbenannt' WHERE name = 'Importiert'`);
      expect((await takeBack(channel, second)).imported, what).toMatchObject([{ kept: [{ kind: what, name: "Umbenannt", reason: "changed" }] }]);
      expect((await check(channel, [first], without(first))).imported, what)
        .toMatchObject([{ seq: first, kept: [{ kind: "counter", name: "Neu", reason: "changed" }] }]);
    }
  });
});

describe("addresses of web pages", () => {
  const ADDRESS = "https://widget.example/eins";
  const page = (values: Json = {}): Json => exported({ kind: "web_page", name: "Seite", settings: { w: 400, h: 300 }, ...values });
  const addresses = async (channel: Channel): Promise<unknown> =>
    JSON.parse((await sql(channel, "SELECT value FROM kv WHERE key = 'widget_addresses'"))[0]?.value as string | undefined ?? "{}");
  const oldPage = (channel: Channel): Promise<Json> => call(channel, "POST", "/widgets", { kind: "web_page", name: "Alt", address: ADDRESS });

  it("are gone after an import, also one without this kind or of the own export", async () => {
    const channel = await addChannel();
    for (const list of [[], [exported()], [page()], null]) {
      await oldPage(channel);
      expect(await addresses(channel)).not.toEqual({});
      await importWidgets(channel, ...list ?? (await exportOf(channel)).widgets as Json[]);
      expect(await addresses(channel), JSON.stringify(list)).toEqual({});
      for (const widget of await widgets(channel)) expect(widget).toMatchObject({ address_host: null, address_revision: null });
    }
  });

  it("stay if the import is refused", async () => {
    const channel = await addChannel();
    const old = await oldPage(channel);
    const { status } = await importInto(channel, { ...await exportOf(channel), widgets: [page({ settings: { w: 1, h: 300 } })] });
    expect(status).toBe(400);
    expect(await widgets(channel)).toEqual([old]);
  });

  it("keep an imported widget that got one since, like one of another size", async () => {
    const channel = await addChannel();
    const old = await oldPage(channel);
    const seq = await importWidgets(channel, page({ name: "Alt" }));
    const [imported] = await widgets(channel);
    const early = await check(channel, [seq], without(seq));
    const changed = await changeWidget(channel, imported!, { address: ADDRESS });
    const addressSeq = await lastSeq(channel);
    // The plan of before the address does not remove it either.
    const stale = await send(channel, "POST", "/changes/restore", { seqs: [seq], ...without(seq), plan_id: early.plan_id });
    expect(stale.status).toBe(409);
    for (const seqs of [[seq], [seq, addressSeq]]) {
      const plan = await check(channel, seqs, without(seq));
      expect(plan.imported, JSON.stringify(seqs)).toMatchObject([{ seq, kept: [{ kind: "widget", name: "Alt", reason: "changed" }] }]);
    }
    const plan = await takeBack(channel, seq);
    expect(element(plan, old.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "address_missing" }, { code: "name_taken" }] });
    expect(await widgets(channel)).toMatchObject([
      { record_id: changed.record_id, name: "Alt", address_host: "widget.example" },
      { record_id: old.record_id, name: expect.not.stringMatching(/^Alt$/u), address_host: null }
    ]);
    expect(Object.keys(await addresses(channel) as Json)).toEqual([changed.record_id]);
  });

  it("do not come back with the old widget once the import is taken back", async () => {
    const channel = await addChannel();
    const old = await oldPage(channel);
    const seq = await importWidgets(channel, page());
    const plan = await takeBack(channel, seq);
    expect(element(plan, old.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "address_missing" }] });
    expect(await addresses(channel)).toEqual({});
    expect(await widgets(channel)).toMatchObject([{ record_id: old.record_id, name: "Alt", address_host: null }]);
  });
});
