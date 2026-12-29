import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { WidgetContext } from "../../src/channel/widgets/context";
import {
  createWidget, decodeWidgetSettings, deleteWidget, encodeWidgetSettings, listWidgets, removeWidgetRows, updateWidget, widgetKindUsable
} from "../../src/channel/widgets/store";
import { DEFAULT_WIDGET_PLACE, widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { hotWordsUnavailable, SETTINGS, STORED_SETTINGS } from "./widget-fixtures";

type Row = Record<string, SqlStorageValue>;

interface ChannelRpc {
  activate(channelId: string): Promise<unknown>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
}

const NOW = Date.UTC(2026, 11, 28);
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => { await cleanupWorkerTestEnvironment(stubs, new Set(), new Set()); });

/** Runs `check` with the context the routes get, in a new active channel. */
async function inChannel(check: (ctx: WidgetContext) => void): Promise<void> {
  const id = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  const rpc = stub as unknown as ChannelRpc;
  await rpc.activate(id);
  await rpc.suppressAlarmsForTest(true);
  await runInDurableObject(stub, (instance: unknown) => {
    check((instance as { widgetContext(): WidgetContext }).widgetContext());
  });
}

const rows = (ctx: WidgetContext, query: string, ...bindings: SqlStorageValue[]): Row[] =>
  ctx.sql.exec(query, ...bindings).toArray();

/** The entries of the history after `seq`, each element with its entry, JSON parsed. */
function entriesAfter(ctx: WidgetContext, seq: number): Array<Record<string, unknown>> {
  return rows(ctx, `SELECT entry.action, entry.actor_id, element.element_kind, element.element_key, element.element_name,
      element.summary, element.before, element.after_print
    FROM change_entry AS entry LEFT JOIN change_element AS element ON element.seq = entry.seq
    WHERE entry.seq > ? ORDER BY entry.seq, element.id`, seq)
    .map((row) => ({ ...row, summary: JSON.parse(String(row.summary)) as unknown,
      before: row.before === null ? null : JSON.parse(String(row.before)) as unknown }));
}

const lastSeq = (ctx: WidgetContext): number =>
  Number(rows(ctx, "SELECT COALESCE(MAX(seq), 0) AS seq FROM change_entry")[0]!.seq);

/** Everything a write could have changed. */
const snapshot = (ctx: WidgetContext): Row[][] => ["widget", "widget_place", "widget_live", "kv", "change_entry", "change_element"]
  .map((table) => rows(ctx, `SELECT * FROM ${table} ORDER BY 1`));

function created(ctx: WidgetContext, name = "Wörter"): WidgetView {
  const result = createWidget(ctx, { kind: "hot_words", name }, testActor, NOW);
  if (!result.ok) throw new Error(result.error);
  return result.widget;
}

const identity = (widget: { revision: number; record_id: string }) =>
  ({ expected_revision: widget.revision, expected_record_id: widget.record_id });

/** A widget of a kind that this version does not know, past the limit of one per kind. */
function insertOther(ctx: WidgetContext, name: string): void {
  ctx.sql.exec("INSERT INTO widget (record_id, kind, name, settings, updated_at) VALUES (?, 'fixture', ?, '{\"v\":1}', ?)",
    crypto.randomUUID(), name, NOW);
}

const show = (ctx: WidgetContext, id: number): void => {
  ctx.sql.exec("INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, '{\"secret\":1}')",
    id, NOW, NOW + 60_000, NOW);
};

describe("stored settings", () => {
  it("carry the version of the kind, which nobody else gets to see", async () => {
    const info = { ...widgetKindInfo("hot_words")!, v: 3 };
    expect(JSON.parse(encodeWidgetSettings(info, { entries: 5 }))).toEqual({ v: 3, entries: 5 });
    expect(decodeWidgetSettings(encodeWidgetSettings(info, { entries: 5 }))).toEqual({ v: 3, settings: { entries: 5 } });
    expect(JSON.parse(encodeWidgetSettings(info, { v: 9, entries: 5 }))).toEqual({ v: 3, entries: 5 });
    expect(decodeWidgetSettings('{"entries":5}')).toEqual({ v: 1, settings: { entries: 5 } });
    for (const broken of ["", "{", "null", "[]", "1"]) expect(decodeWidgetSettings(broken)).toBeNull();
    await inChannel((ctx) => {
      expect(created(ctx).settings).toEqual(SETTINGS);
      expect(rows(ctx, "SELECT settings FROM widget")).toEqual([{ settings: STORED_SETTINGS }]);
    });
  });
});

describe("usable kinds", () => {
  it("are the available ones, in test mode every known one", () => {
    expect(widgetKindUsable("hot_words", false)).toBe(true);
    expect(widgetKindUsable("fixture", true)).toBe(false);
    hotWordsUnavailable();
    expect(widgetKindUsable("hot_words", false)).toBe(false);
    expect(widgetKindUsable("hot_words", true)).toBe(true);
  });
});

describe("history", () => {
  it("creating writes one entry", async () => {
    await inChannel((ctx) => {
      const seq = lastSeq(ctx);
      const widget = created(ctx, "  Wörter ");
      expect(widget).toEqual({ id: 1, record_id: expect.any(String), revision: 1, kind: "hot_words", name: "Wörter", settings: SETTINGS,
        place: DEFAULT_WIDGET_PLACE, places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], live: null, chat: "error",
        overlay_outdated: false });
      expect(listWidgets(ctx)).toEqual([widget]);
      expect(rows(ctx, "SELECT * FROM widget_place")).toEqual([{ widget_id: 1, overlay: "main", ...DEFAULT_WIDGET_PLACE }]);
      expect(entriesAfter(ctx, seq)).toEqual([{ action: "create", actor_id: testActor.id, element_kind: "widget",
        element_key: widget.record_id, element_name: "Wörter", summary: {}, before: null, after_print: expect.any(String) }]);
    });
  });

  const place = { x: 10, y: -20.5, sw: 40 };
  for (const [what, patch, field] of [
    ["renaming", { name: "Neu" }, "name"], ["moving", { place }, "places"]
  ] as const) {
    it(`${what} writes one entry with the state before`, async () => {
      await inChannel((ctx) => {
        const widget = created(ctx);
        const seq = lastSeq(ctx);
        const result = updateWidget(ctx, widget.id, { ...patch, ...identity(widget) }, testActor, NOW + 1);
        expect(result).toEqual({ ok: true, widget: { ...widget, ...patch,
          places: [{ overlay: "main", place: "place" in patch ? patch.place : DEFAULT_WIDGET_PLACE }], revision: widget.revision + 1 } });
        expect(entriesAfter(ctx, seq)).toEqual([{ action: "update", actor_id: testActor.id, element_kind: "widget",
          element_key: widget.record_id, element_name: "Wörter", after_print: expect.any(String),
          summary: { fields: [field], ...("name" in patch ? { name: "Neu" } : {}) },
          before: { id: widget.id, record_id: widget.record_id, kind: "hot_words", name: "Wörter", settings: STORED_SETTINGS,
            revision: widget.revision, updated_at: NOW,
            places: [["main", DEFAULT_WIDGET_PLACE.x, DEFAULT_WIDGET_PLACE.y, DEFAULT_WIDGET_PLACE.sw]] } }]);
      });
    });
  }

  it("changing the settings writes one entry that names them", async () => {
    await inChannel((ctx) => {
      const widget = created(ctx);
      const settings = { ...SETTINGS, entries: 7 };
      const seq = lastSeq(ctx);
      expect(updateWidget(ctx, widget.id, { settings, ...identity(widget) }, testActor, NOW)).toMatchObject({ ok: true,
        widget: { settings, revision: widget.revision + 1 } });
      expect(entriesAfter(ctx, seq)).toMatchObject([{ action: "update", summary: { fields: ["settings"] },
        before: { settings: STORED_SETTINGS } }]);
    });
  });

  it("names every place of a widget, sorted by overlay, and never what is shown", async () => {
    await inChannel((ctx) => {
      const widget = created(ctx);
      for (const overlay of ["zweites", "alt"]) {
        ctx.sql.exec("INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, 1, 2, 3)", widget.id, overlay);
      }
      show(ctx, widget.id);
      const seq = lastSeq(ctx);
      expect(updateWidget(ctx, widget.id, { place, ...identity(widget) }, testActor, NOW).ok).toBe(true);
      const [entry] = entriesAfter(ctx, seq) as Array<{ before: Record<string, unknown> }>;
      expect((entry!.before.places as unknown[][]).map(([overlay]) => overlay)).toEqual(["alt", "main", "zweites"]);
      expect(JSON.stringify(entry)).not.toContain("secret");
      expect(rows(ctx, "SELECT overlay, x FROM widget_place ORDER BY overlay"))
        .toEqual([{ overlay: "alt", x: 1 }, { overlay: "main", x: 10 }, { overlay: "zweites", x: 1 }]);
    });
  });

  it("deleting writes one entry with the state before and leaves no row", async () => {
    await inChannel((ctx) => {
      const widget = created(ctx);
      show(ctx, widget.id);
      const seq = lastSeq(ctx);
      expect(deleteWidget(ctx, widget.id, identity(widget), testActor, NOW)).toMatchObject({ ok: true,
        widget: { record_id: widget.record_id } });
      expect(entriesAfter(ctx, seq)).toMatchObject([{ action: "delete", element_kind: "widget", element_key: widget.record_id,
        before: { name: "Wörter", places: [["main", 3, 5, 29]] }, after_print: null }]);
      for (const table of ["widget", "widget_place", "widget_live"]) expect(rows(ctx, `SELECT * FROM ${table}`), table).toEqual([]);
    });
  });

  it("changes nothing if the entry cannot be written", async () => {
    await inChannel((ctx) => {
      insertOther(ctx, "Vorhanden");
      show(ctx, 1);
      const [{ record_id }] = rows(ctx, "SELECT record_id FROM widget") as [{ record_id: string }];
      const expected = { expected_revision: 1, expected_record_id: record_id };
      ctx.sql.exec("ALTER TABLE change_element RENAME TO change_element_gone");
      const state = () => ["widget", "widget_place", "widget_live", "kv", "change_entry"].map((table) => rows(ctx, `SELECT * FROM ${table}`));
      const before = state();
      for (const write of [
        () => createWidget(ctx, { kind: "hot_words", name: "Neu" }, testActor, NOW),
        () => updateWidget(ctx, 1, { name: "Neu", place, ...expected }, testActor, NOW),
        () => deleteWidget(ctx, 1, expected, testActor, NOW)
      ]) {
        expect(write).toThrow("change_log_failed");
        expect(state()).toEqual(before);
      }
      ctx.sql.exec("ALTER TABLE change_element_gone RENAME TO change_element");
    });
  });
});

describe("refused input", () => {
  const invalid = (field: string, code: string) => ({ ok: false, error: "validation_failed", status: 400, fields: [{ field, code }] });

  it("writes nothing on creating", async () => {
    await inChannel((ctx) => {
      insertOther(ctx, "Vergeben");
      const before = snapshot(ctx);
      const create = (input: { kind?: string; name?: string; settings?: unknown }) =>
        createWidget(ctx, { kind: "hot_words", name: "Neu", ...input }, testActor, NOW);
      expect(create({ name: "" })).toEqual(invalid("name", "text"));
      expect(create({ name: "   " })).toEqual(invalid("name", "text"));
      expect(create({ name: "x".repeat(41) })).toEqual(invalid("name", "text"));
      expect(create({ name: " Vergeben " })).toEqual(invalid("name", "duplicate"));
      expect(create({ settings: { ...SETTINGS, farbe: "rot" } })).toEqual(invalid("farbe", "unknown"));
      expect(create({ settings: null })).toEqual(invalid("settings", "object_required"));
      expect(create({ kind: "poll" })).toEqual({ ok: false, error: "widget_kind_unknown", status: 400 });
      hotWordsUnavailable();
      expect(createWidget({ ...ctx, testMode: false }, { kind: "hot_words", name: "Neu" }, testActor, NOW))
        .toEqual({ ok: false, error: "widget_kind_unavailable", status: 409 });
      expect(snapshot(ctx)).toEqual(before);
      expect(create({ name: "x".repeat(40) }).ok).toBe(true);
    });
  });

  it("writes nothing for a second widget of a single kind", async () => {
    await inChannel((ctx) => {
      created(ctx);
      const before = snapshot(ctx);
      expect(createWidget(ctx, { kind: "hot_words", name: "Zweites" }, testActor, NOW))
        .toEqual({ ok: false, error: "widget_kind_taken", status: 409 });
      expect(snapshot(ctx)).toEqual(before);
    });
  });

  it("writes nothing for an eleventh widget of text_image, and hot_words is still possible", async () => {
    await inChannel((ctx) => {
      const create = (name: string) => createWidget(ctx, { kind: "text_image", name }, testActor, NOW);
      for (let index = 1; index <= 10; index += 1) expect(create(`Banner ${String(index)}`).ok).toBe(true);
      const before = snapshot(ctx);
      expect(create("Banner 11")).toEqual({ ok: false, error: "widget_kind_limit", status: 409 });
      expect(snapshot(ctx)).toEqual(before);
      expect(createWidget(ctx, { kind: "hot_words", name: "Neu" }, testActor, NOW).ok).toBe(true);
    });
  });

  it("writes nothing for widget 21, but creates number 20", async () => {
    await inChannel((ctx) => {
      for (let index = 1; index <= 20; index += 1) insertOther(ctx, `Widget ${String(index)}`);
      const before = snapshot(ctx);
      expect(createWidget(ctx, { kind: "hot_words", name: "Neu" }, testActor, NOW))
        .toEqual({ ok: false, error: "widget_limit", status: 409 });
      expect(snapshot(ctx)).toEqual(before);
      ctx.sql.exec("DELETE FROM widget WHERE name = 'Widget 20'");
      expect(createWidget(ctx, { kind: "hot_words", name: "Neu" }, testActor, NOW).ok).toBe(true);
    });
  });

  it("writes nothing on changing", async () => {
    await inChannel((ctx) => {
      const widget = created(ctx);
      insertOther(ctx, "Vergeben");
      const before = snapshot(ctx);
      const update = (patch: { name?: string; settings?: unknown; place?: unknown }) =>
        updateWidget(ctx, widget.id, { ...patch, ...identity(widget) }, testActor, NOW);
      expect(update({ name: "" })).toEqual(invalid("name", "text"));
      expect(update({ name: "x".repeat(41) })).toEqual(invalid("name", "text"));
      expect(update({ name: "Vergeben" })).toEqual(invalid("name", "duplicate"));
      expect(update({ settings: { ...SETTINGS, farbe: "rot" } })).toEqual(invalid("farbe", "unknown"));
      for (const place of [null, { x: 1, y: 2 }, { x: 1, y: 2, sw: 0 }, { x: 151, y: 2, sw: 10 }]) {
        expect(update({ name: "Neu", place })).toEqual(invalid("place", "range"));
      }
      expect(snapshot(ctx)).toEqual(before);
      // Its own name is no duplicate.
      expect(update({ name: "Wörter" }).ok).toBe(true);
    });
  });
});

describe("identity", () => {
  it("raises the revision by one with every change", async () => {
    await inChannel((ctx) => {
      let widget = created(ctx);
      for (const name of ["Eins", "Zwei", "Drei"]) {
        const result = updateWidget(ctx, widget.id, { name, ...identity(widget) }, testActor, NOW);
        if (!result.ok) throw new Error(result.error);
        expect(result.widget.revision).toBe(widget.revision + 1);
        widget = result.widget;
      }
    });
  });

  it("refuses a wrong or missing revision or record id, and an unknown widget", async () => {
    await inChannel((ctx) => {
      const widget = created(ctx);
      const before = snapshot(ctx);
      const { revision, record_id } = widget;
      for (const write of [
        (id: number, expected: { expected_revision: unknown; expected_record_id: unknown }) =>
          updateWidget(ctx, id, { name: "Neu", ...expected }, testActor, NOW),
        (id: number, expected: { expected_revision: unknown; expected_record_id: unknown }) =>
          deleteWidget(ctx, id, expected, testActor, NOW)
      ]) {
        for (const missing of [undefined, null, "1", 1.5, -1]) {
          expect(write(widget.id, { expected_revision: missing, expected_record_id: record_id }))
            .toEqual({ ok: false, error: "invalid_expected_revision", status: 400 });
        }
        expect(write(widget.id, { expected_revision: revision + 1, expected_record_id: record_id }))
          .toEqual({ ok: false, error: "revision_conflict", status: 409, revision });
        for (const other of [undefined, crypto.randomUUID()]) {
          expect(write(widget.id, { expected_revision: revision, expected_record_id: other }))
            .toEqual({ ok: false, error: "record_identity_conflict", status: 409, revision, record_id });
        }
        expect(write(widget.id + 1, { expected_revision: revision, expected_record_id: record_id }))
          .toEqual({ ok: false, error: "widget_not_found", status: 404 });
      }
      expect(snapshot(ctx)).toEqual(before);
    });
  });

  it("gives a widget that reuses an id a revision the old one never had", async () => {
    await inChannel((ctx) => {
      const old = created(ctx);
      const renamed = updateWidget(ctx, old.id, { name: "Umbenannt", ...identity(old) }, testActor, NOW);
      if (!renamed.ok) throw new Error(renamed.error);
      expect(deleteWidget(ctx, old.id, identity(renamed.widget), testActor, NOW).ok).toBe(true);
      const fresh = created(ctx);
      expect(fresh.id).toBe(old.id);
      expect(fresh.revision).toBeGreaterThan(renamed.widget.revision);
      const before = snapshot(ctx);
      for (const stale of [old, renamed.widget]) {
        expect(updateWidget(ctx, fresh.id, { name: "Neu", ...identity(stale) }, testActor, NOW)).toMatchObject({ status: 409 });
        expect(deleteWidget(ctx, fresh.id, identity(stale), testActor, NOW)).toMatchObject({ status: 409 });
      }
      expect(snapshot(ctx)).toEqual(before);
    });
  });

  it("removeWidgetRows raises the high water and removes only its own rows", async () => {
    await inChannel((ctx) => {
      insertOther(ctx, "Bleibt");
      const widget = created(ctx);
      for (const id of [1, widget.id]) show(ctx, id);
      ctx.transaction(() => { removeWidgetRows(ctx, widget.id, 41); });
      expect(ctx.readKv("revision_high_water")).toBe("41");
      expect(rows(ctx, "SELECT name FROM widget")).toEqual([{ name: "Bleibt" }]);
      expect(rows(ctx, "SELECT widget_id FROM widget_live")).toEqual([{ widget_id: 1 }]);
      expect(rows(ctx, "SELECT widget_id FROM widget_place")).toEqual([]);
    });
  });
});

describe("listWidgets", () => {
  it("lists by id, with what is shown but never the stored progress", async () => {
    await inChannel((ctx) => {
      insertOther(ctx, "Zuletzt im Alphabet");
      const widget = created(ctx, "Anfang");
      show(ctx, widget.id);
      const list = listWidgets(ctx);
      expect(list.map(({ name, live }) => [name, live])).toEqual([["Zuletzt im Alphabet", null],
        ["Anfang", { shown_at: NOW, hide_at: NOW + 60_000, notice: null }]]);
      expect(JSON.stringify(list)).not.toContain("secret");
    });
  });
});
