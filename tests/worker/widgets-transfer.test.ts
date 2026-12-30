import { describe, expect, it, vi } from "vitest";
import { widgetKindInfo } from "../../src/shared/widgets";
import { addOverlay } from "./overlays-fixtures";
import { addChannel, call, check, identity, lastSeq, manageChannels, remove, send, sql, type Channel, type Json } from "./restore-fixtures";
import { addPlace, alarmAt, changeWidget, exported, exportOf, hotWordsUnavailable, importInto, newWidget, openPage, PLACE, planAlarms, SETTINGS, show,
  stored, widgets, withoutReconciliation } from "./widget-fixtures";

manageChannels();
withoutReconciliation();

const HOT_WORDS = widgetKindInfo("hot_words")!;
const TEXT_IMAGE = widgetKindInfo("text_image")!.defaults();

/** Imports what the channel exports, with these widgets. */
async function importWidgets(channel: Channel, list: unknown, more: Json = {}): Promise<{ status: number; body: Json }> {
  return importInto(channel, { ...await exportOf(channel), ...more, widgets: list });
}

async function accepted(result: Promise<{ status: number; body: Json }>): Promise<Json> {
  const { status, body } = await result;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

describe("an export", () => {
  it("does not mention widgets if there are none", async () => {
    expect(await exportOf(await addChannel())).not.toHaveProperty("widgets");
  });

  it("has kind, name, settings and places of a widget, and nothing of what is shown", async () => {
    const channel = await addChannel();
    const widget = await changeWidget(channel, await newWidget(channel), { place: PLACE });
    const { key } = await addOverlay(channel.id);
    await addPlace(channel, widget, key);
    await show(channel, widget);
    await sql(channel, "UPDATE widget SET settings = '{\"entries\":5,\"v\":1}'");
    await sql(channel, "UPDATE widget_live SET data = '{\"geheim\":1}'");
    const { version, widgets: list } = await exportOf(channel);
    expect(version).toBe(1);
    expect(list).toEqual([{ kind: "hot_words", name: "Wörter", settings: { entries: 5 },
      places: expect.arrayContaining([{ overlay: "main", ...PLACE }, { overlay: key, x: 1, y: 2, sw: 3 }]) }]);
    expect((list as Json[])[0]!.places).toHaveLength(2);
  });
});

describe("an import", () => {
  it("makes the same widgets in another channel, hidden", async () => {
    const [source, target] = [await addChannel(), await addChannel()];
    const widget = await changeWidget(source, await newWidget(source), { place: PLACE });
    await addPlace(source, widget);
    await show(source, widget);
    await sql(source, "UPDATE widget SET settings = '{\"v\":1,\"entries\":5}'");
    vi.spyOn(HOT_WORDS, "validate").mockImplementation((raw) => ({ ok: true, settings: raw as Json }));
    const body = await exportOf(source);

    expect((await accepted(importInto(target, body))).imported).toMatchObject({ widgets: 1 });
    expect((await exportOf(target)).widgets).toEqual(body.widgets);
    const { widget: [row], widget_live: live } = await stored(target);
    expect(row).toMatchObject({ kind: "hot_words", name: "Wörter", settings: '{"entries":5,"v":1}' });
    expect(row!.record_id).not.toBe(widget.record_id);
    expect(live).toEqual([]);
    expect(await widgets(target)).toMatchObject([{ settings: { entries: 5 }, place: PLACE, live: null }]);
  });

  it("makes a hot_words widget outside of test mode", async () => {
    const channel = await addChannel();
    await channel.rpc.setActionEnvironmentForTest!({ TEST_MODE: "0" });
    await accepted(importWidgets(channel, [exported()]));
    expect(await widgets(channel)).toMatchObject([{ kind: "hot_words", name: "Importiert", settings: SETTINGS, place: PLACE }]);
  });

  it("takes as many places as a widget may have, and such a widget can be changed, deleted and restored", async () => {
    const channel = await addChannel();
    const keys = ["main"];
    for (let index = 1; index < 20; index += 1) keys.push((await addOverlay(channel.id, { name: `Szene ${String(index)}` })).key);
    const places = keys.map((overlay) => ({ overlay, ...PLACE }));
    await accepted(importWidgets(channel, [exported({ places })]));
    const [widget] = await widgets(channel);
    const changed = await changeWidget(channel, widget!, { name: "Neu" });
    const before = await stored(channel);
    expect(before.widget_place).toHaveLength(20);
    const seqs = [await remove(channel, "/widgets", changed)];
    const { plan_id } = await check(channel, seqs);
    await call(channel, "POST", "/changes/restore", { seqs, plan_id });
    expect((await stored(channel)).widget_place).toEqual(before.widget_place);
  });

  it("takes a widget without a place on main, and leaves out one of an unknown kind", async () => {
    const channel = await addChannel();
    const { key } = await addOverlay(channel.id);
    for (const places of [[], [{ overlay: key, ...PLACE }]]) {
      const body = await accepted(importWidgets(channel, [exported({ places }), exported({ kind: "fixture", name: "Später" })]));
      expect(body).toMatchObject({ imported: { widgets: 1 }, skipped: { widgets: [{ name: "Später", kind: "fixture" }], places: [] } });
      expect(await stored(channel)).toMatchObject({ widget: [{ name: "Importiert" }], widget_place: places });
    }
  });

  it("without the key removes every widget with its places and hides it, with one message", async () => {
    const channel = await addChannel();
    const body = await exportOf(channel);
    const widget = await newWidget(channel);
    await addPlace(channel, widget);
    await show(channel, widget);
    const news = await openPage(channel);
    expect((await accepted(importInto(channel, body))).imported).toMatchObject({ widgets: 0 });
    expect(await stored(channel)).toEqual({ widget: [], widget_place: [], widget_live: [] });
    expect(await news()).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1920, h: 1080 }, items: [] }]);
  });

  it.each(["show", "hide"])("lets %s from before it not switch the widget that has its number now", async (to) => {
    const channel = await addChannel();
    const before = await newWidget(channel);
    await accepted(importWidgets(channel, [exported()]));
    const [after] = await widgets(channel);
    expect(after).toMatchObject({ id: before.id, name: "Importiert" });
    if (to === "hide") await show(channel, after!);
    const news = await openPage(channel);
    const state = await stored(channel);

    const response = await send(channel, "POST", `/widgets/${String(before.id)}/${to}`,
      { expected_record_id: before.record_id });
    expect([response.status, await response.json()]).toEqual([409,
      { error: "record_identity_conflict", revision: after!.revision, record_id: after!.record_id }]);
    expect(await stored(channel)).toEqual(state);
    expect(await news()).toEqual([]);
  });

  it("does not show the widget that takes the id of a shown one", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await addPlace(channel, widget);
    await show(channel, widget);
    const news = await openPage(channel);
    await accepted(importWidgets(channel, [exported()]));
    expect(await widgets(channel)).toMatchObject([{ id: widget.id, name: "Importiert", place: PLACE, live: null }]);
    expect((await stored(channel)).widget_place).toEqual([{ widget_id: widget.id, overlay: "main", ...PLACE }]);
    expect(await news()).toMatchObject([{ t: "widgets", items: [] }]);
  });

  it("that also changes the scene sends only the state in the end", async () => {
    const channel = await addChannel();
    await show(channel, await newWidget(channel));
    const news = await openPage(channel);
    const { settings } = await exportOf(channel);
    await accepted(importWidgets(channel, [exported()], { settings: { ...settings, alert_box: { preset: "custom", w: 800, h: 600 } } }));
    expect(await news()).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 800, h: 600 }, items: [] }]);
  });

  it("sends nothing while no widget is shown, or if it is refused", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const news = await openPage(channel);
    await accepted(importWidgets(channel, [exported()]));
    expect(await news()).toEqual([]);

    await show(channel, widget);
    await news();
    expect((await importWidgets(channel, [exported({ name: "" })])).status).toBe(400);
    // Only noticed in the transaction, after the widgets were replaced.
    const { settings } = await exportOf(channel);
    expect((await importWidgets(channel, [], { settings: { ...settings, timezone: "Nirgendwo" } })).body)
      .toMatchObject({ error: "validation_failed", fields: [{ field: "settings", code: "invalid" }] });
    expect(await news()).toEqual([]);
    expect(await widgets(channel)).toMatchObject([{ name: "Importiert", live: { shown_at: expect.any(Number) } }]);
  });

  it("plans the alarm again without the widgets that were shown", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await planAlarms(channel);
    vi.spyOn(HOT_WORDS, "hideAfterMs").mockReturnValue(30_000);
    await show(channel, widget);
    const [live] = (await stored(channel)).widget_live;
    expect(await alarmAt(channel)).toBe(live!.hide_at);
    await accepted(importWidgets(channel, []));
    expect(await alarmAt(channel)).not.toBe(live!.hide_at);
    // Nor is it due before: nothing else is waiting.
    expect(await alarmAt(channel)).toBeGreaterThan(live!.hide_at as number);
  });

  it("is one entry that has the deleted widgets with their state and the new ones without", async () => {
    const channel = await addChannel();
    const widget = await changeWidget(channel, await newWidget(channel), { place: PLACE });
    await accepted(importWidgets(channel, [exported()]));
    const [now] = await widgets(channel);
    const seq = await lastSeq(channel);
    expect(await sql(channel, "SELECT action FROM change_entry WHERE seq = ?", seq)).toEqual([{ action: "import" }]);
    const elements = await sql(channel, `SELECT element_key, element_name, before, after_print, state_version, guarded FROM change_element
      WHERE seq = ? AND element_kind = 'widget' ORDER BY id`, seq);
    expect(elements).toMatchObject([
      { element_key: widget.record_id, element_name: "Wörter", after_print: null, state_version: 19, guarded: 1 },
      { element_key: now!.record_id, element_name: "Importiert", before: null, after_print: expect.any(String), state_version: null }]);
    expect(JSON.parse(elements[0]!.before as string)).toMatchObject({ name: "Wörter", places: [["main", PLACE.x, PLACE.y, PLACE.sw]] });
  });

  it("leaves nothing to whoever still has a widget from before, although the id is the same", async () => {
    const channel = await addChannel();
    const first = await newWidget(channel);
    const last = await changeWidget(channel, first, { place: PLACE });
    await accepted(importWidgets(channel, [exported()]));
    const [now] = await widgets(channel);
    expect(now!.id).toBe(last.id);
    expect(now!.record_id).not.toBe(last.record_id);
    expect(now!.revision).toBeGreaterThan(last.revision as number);
    for (const stale of [first, last]) {
      for (const [method, body] of [["PUT", { name: "Alt", ...identity(stale) }], ["DELETE", identity(stale)]] as const) {
        const response = await send(channel, method, `/widgets/${String(last.id)}`, body);
        expect([response.status, await response.json()], method).toEqual([409, { error: "revision_conflict", revision: now!.revision }]);
      }
    }
    // Even with the right revision it is another widget.
    const other = await send(channel, "DELETE", `/widgets/${String(last.id)}`,
      { expected_revision: now!.revision, expected_record_id: last.record_id });
    expect([other.status, await other.json()]).toMatchObject([409, { error: "record_identity_conflict", record_id: now!.record_id }]);
    expect(await widgets(channel)).toEqual([now]);
  });
});

describe("an import with a mistake in the widgets changes nothing", () => {
  const place = { overlay: "main", ...PLACE };
  const cases: Array<[string, unknown, string, string]> = [
    ["no list", {}, "widgets", "array_required"],
    ["null instead of a list", null, "widgets", "array_required"],
    ["no object", ["hot_words"], "widgets[0]", "shape"],
    ["an unknown key", [exported({ id: 1 })], "widgets[0].id", "unknown_key"],
    ["no kind", [exported({ kind: undefined })], "widgets[0].kind", "widget_kind_unknown"],
    ["an empty name", [exported({ name: " " })], "widgets[0].name", "text"],
    ["a name that is too long", [exported({ name: "x".repeat(41) })], "widgets[0].name", "text"],
    ["no name", [exported({ name: undefined })], "widgets[0].name", "text"],
    ["a name twice", [exported(), exported({ name: "Importiert " })], "widgets[1].name", "duplicate"],
    ["no settings", [exported({ settings: undefined })], "widgets[0].settings", "object_required"],
    ["settings that are not allowed", [exported({ settings: { ...SETTINGS, farbe: "rot" } })], "widgets[0].settings.farbe", "unknown"],
    ["the version of the settings", [exported({ settings: { ...SETTINGS, v: 1 } })], "widgets[0].settings.v", "unknown"],
    ["places that are no list", [exported({ places: place })], "widgets[0].places", "array_required"],
    ["two places on one overlay", [exported({ places: [place, { ...place, x: 5 }] })], "widgets[0].places[1].overlay", "duplicate"],
    ["more than 20 places", [exported({ places: [place, ...Array.from({ length: 20 }, (_, index) =>
      ({ ...place, overlay: `overlay-${String(index)}` }))] })], "widgets[0].places", "place_limit"],
    ["an overlay key that is too long", [exported({ places: [place, { ...place, overlay: "x".repeat(41) }] })],
      "widgets[0].places[1].overlay", "text"],
    ["a place without overlay", [exported({ places: [place, PLACE] })], "widgets[0].places[1].overlay", "text"],
    ["a place out of range", [exported({ places: [{ ...place, sw: 0 }] })], "widgets[0].places[0]", "range"],
    ["a place with something else", [exported({ places: [{ ...place, h: 5 }] })], "widgets[0].places[0]", "range"],
    ["two of a single kind", [exported(), exported({ name: "Zweites" })], "widgets[1].kind", "widget_kind_taken"],
    ["eleven of a kind that may be there ten times", Array.from({ length: 11 }, (_, index) =>
      exported({ kind: "text_image", name: `Banner ${String(index)}`, settings: TEXT_IMAGE })), "widgets[10].kind", "widget_kind_limit"],
    ["more than 20", Array.from({ length: 21 }, (_, index) => exported({ name: `Widget ${String(index)}` })), "widgets", "widget_limit"]
  ];
  for (const [what, list, field, code] of cases) {
    it(what, async () => {
      const channel = await addChannel();
      const widget = await newWidget(channel);
      await show(channel, widget);
      const before = [await stored(channel), await exportOf(channel), await lastSeq(channel)];
      const result = await importWidgets(channel, list, { counters: [{ name: "neu", label: "Neu", value: 1, goal: null }] });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe("validation_failed");
      expect(result.body.fields).toContainEqual({ field, code });
      expect([await stored(channel), await exportOf(channel), await lastSeq(channel)]).toEqual(before);
    });
  }

  it("a kind that is not available yet, outside of test mode", async () => {
    hotWordsUnavailable();
    const channel = await addChannel();
    await newWidget(channel);
    const before = await stored(channel);
    await channel.rpc.setActionEnvironmentForTest!({ TEST_MODE: "0" });
    expect(await importWidgets(channel, [exported()])).toMatchObject({ status: 400,
      body: { error: "validation_failed", fields: [{ field: "widgets[0].kind", code: "widget_kind_unavailable" }] } });
    expect(await stored(channel)).toEqual(before);
    await accepted(importWidgets(channel, []));
    expect((await call(channel, "GET", "/widgets")).widgets).toEqual([]);
  });
});
