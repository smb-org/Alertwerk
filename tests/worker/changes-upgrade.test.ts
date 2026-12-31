import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_GROUPS } from "../../src/channel/changes/settings";
import { readElementState, readMembersState } from "../../src/channel/changes/state";
import { upgradeState, type StateUpgrade } from "../../src/channel/changes/upgrade";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { validateRule } from "../../src/rules";
import type { ChangeElementKind } from "../../src/shared/changes";
import { validateComposition } from "../../src/shared/compose";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { STORED_SETTINGS } from "./widget-fixtures";

interface StoredState { kind: ChangeElementKind; key: string; name: string; refs: unknown; before: Record<string, unknown> }
interface Fixture { version: number; states: StoredState[] }

/** The first version with a change history. */
const FIRST_VERSION = 17;
const MEDIA_KINDS = new Map([[3, "video"], [4, "audio"], [5, "image"]]);
const files = import.meta.glob<Fixture>("../fixtures/changes/schema-*.json", { eager: true, import: "default" });
const fixtures = Object.entries(files).map(([path, fixture]) => ({ path, ...fixture }));
const versions = Array.from({ length: SCHEMA_VERSION - FIRST_VERSION + 1 }, (_, index) => FIRST_VERSION + index);
const current = (): Fixture => fixtures.find((fixture) => fixture.version === SCHEMA_VERSION)!;
const example = (kind: ChangeElementKind): Record<string, unknown> =>
  structuredClone(current().states.find((state) => state.kind === kind)!.before);
const upgrade = (kind: ChangeElementKind, row: unknown, version = SCHEMA_VERSION): ReturnType<typeof upgradeState> =>
  upgradeState(kind, JSON.stringify(row), version);

const CORRUPT = { ok: false, reason: "corrupt" };
const OLD_FORMAT = { ok: false, reason: "old_format" };
const stubs = new Set<ChannelAlarmStub>();

afterEach(() => cleanupWorkerTestEnvironment(stubs, new Set(), new Set()));

/** What saving would say about the state; the references are checked elsewhere. */
function issues(kind: ChangeElementKind, row: Record<string, unknown>): unknown[] {
  const json = (column: string): unknown => JSON.parse(String(row[column]));
  if (kind === "alert") return validateComposition(json("doc"), MEDIA_KINDS).errors;
  if (kind === "rule") return validateRule({ event_type: row.event_type, name: row.name, enabled: row.enabled === 1,
    priority: row.priority, conditions: json("conditions"), text_override: row.text_override, cooldown_s: row.cooldown_s,
    cooldown_scope: row.cooldown_scope, always_actions: json("always_actions"), choices: json("choices"),
    tts_user_text: row.tts_user_text === null ? null : row.tts_user_text === 1, is_fallback: row.is_fallback === 1,
    is_legacy_fallback: row.is_legacy_fallback === 1, include_gifts: row.include_gifts === 1 });
  return [];
}

describe("Beispielstände", () => {
  it("es gibt je Schemaversion ab 17 eine Datei", () => {
    expect(fixtures.map(({ path }) => path).sort())
      .toEqual(versions.map((version) => `../fixtures/changes/schema-${String(version)}.json`));
    for (const { path, version } of fixtures) expect(path).toContain(`schema-${String(version)}.json`);
  });

  it("jede Datei enthält jede zurückholbare Elementart und jede Gruppe der Einstellungen", () => {
    for (const { version, states } of fixtures) {
      expect(new Set(states.map(({ kind }) => kind))).toEqual(
        new Set(["alert", "rule", "rule_order", "list", "list_members", "counter", "media", "settings",
          ...(version >= 18 ? ["widget"] : []), ...(version >= 19 ? ["overlay"] : [])]));
      expect(states.filter(({ kind }) => kind === "settings").map(({ key }) => key).sort())
        .toEqual([...Object.keys(CONFIG_GROUPS), "block_terms", "topfi", "voice"].sort());
    }
  });

  it("enthält Alerts mit und ohne Ablauf nach der Stimme", () => {
    const ordered = current().states.filter(({ kind }) => kind === "alert")
      .map(({ before }) => /"start":"after_voice"/u.test(String(before.doc)) && /"end":"with_voice"/u.test(String(before.doc)));
    expect(ordered).toEqual([false, true]);
  });

  it("jeder festgehaltene Beispielstand ist noch zurückholbar", () => {
    for (const { version, states } of fixtures) {
      for (const { kind, key, before } of states) {
        const result = upgradeState(kind, JSON.stringify(before), version);
        expect(result.ok, `${String(version)} ${kind} ${key}`).toBe(true);
        if (!result.ok) continue;
        expect(issues(kind, result.state), `${String(version)} ${kind} ${key}`).toEqual([]);
        if (version === SCHEMA_VERSION) expect(result.state).toEqual(before);
      }
    }
  });

  it("die Datei der aktuellen Version hat genau die Form, die heute gespeichert wird", async () => {
    const id = uniqueTwitchId();
    const stub = env.CHANNEL.getByName(id);
    stubs.add(stub as unknown as ChannelAlarmStub);
    const rpc = stub as unknown as { activate(id: string): Promise<unknown>; suppressAlarmsForTest(on: boolean): Promise<void> };
    await rpc.activate(id);
    await rpc.suppressAlarmsForTest(true);
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      sql.exec("INSERT INTO counter (name, label, updated_at) VALUES ('jubel', 'Jubel', 1)");
      sql.exec("INSERT INTO media (r2_key, kind, mime, bytes, name, created_at) VALUES ('clip', 'video', 'video/webm', 1, 'Clip', 1)");
      sql.exec("INSERT INTO widget (id, record_id, kind, name, settings, updated_at) VALUES (1, 'widget', 'hot_words', 'Wörter', ?, 1)", STORED_SETTINGS);
      sql.exec("INSERT INTO widget_place (widget_id, x, y, sw) VALUES (1, 3, 5.5, 29)");
      sql.exec("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES ('szene', 'Hochkant', 1080, 1920, 'kennung', 1)");
      const readKv = (key: string): string | null =>
        sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
      for (const [kind, query] of [["alert", "SELECT record_id AS key FROM alert"], ["rule", "SELECT record_id AS key FROM rule"],
        ["list", "SELECT record_id AS key FROM user_list"], ["counter", "SELECT name AS key FROM counter"],
        ["widget", "SELECT record_id AS key FROM widget"], ["overlay", "SELECT record_id AS key FROM overlay"],
        ["media", "SELECT id AS key FROM media"], ["rule_order", "SELECT event_type AS key FROM rule"]] as const) {
        const key = String(sql.exec(`${query} LIMIT 1`).one().key);
        const row = readElementState({ sql, readKv }, kind, key)!.row;
        expect(Object.keys(example(kind)).sort(), kind).toEqual(Object.keys(row).sort());
        // Whatever is stored today can also be read again.
        expect(upgrade(kind, row), kind).toEqual({ ok: true, state: row });
      }

      const list = sql.exec<{ id: number; record_id: string }>("SELECT id, record_id FROM user_list LIMIT 1").one();
      const { user_ids: userIds, members } = example("list_members") as { user_ids: string[]; members: SqlStorageValue[][] };
      sql.exec("INSERT INTO list_member (list_id, user_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
        list.id, ...members[0]!);
      const some = readMembersState({ sql }, list.record_id, userIds)!.row;
      expect(some).toEqual(example("list_members"));
      expect(upgrade("list_members", some)).toEqual({ ok: true, state: some });

      const settings = current().states.filter((state) => state.kind === "settings");
      const read = (key: string): Record<string, unknown> => readElementState({ sql, readKv }, "settings", key)!.row;
      for (const { key, before } of settings) {
        // What a new channel starts with has no other keys than the example.
        expect(Object.keys(before), key).toEqual(expect.arrayContaining(Object.keys(read(key))));
        expect(upgrade("settings", read(key)), key).toEqual({ ok: true, state: read(key) });
      }
      const save = (key: string, value: unknown): void => {
        sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key,
          JSON.stringify(value));
      };
      const stored = (key: string): Record<string, unknown> => settings.find((state) => state.key === key)!.before;
      save("config", Object.fromEntries(Object.keys(CONFIG_GROUPS).flatMap((group) => Object.entries(stored(group)))));
      save("block_terms", stored("block_terms").block_terms);
      save("voice_default", stored("voice"));
      save("topfi", stored("topfi"));
      for (const { key, before } of settings) expect(read(key), key).toEqual(before);
    });
  });
});

describe("upgradeState", () => {
  it("defektes JSON ergibt corrupt", () => {
    for (const text of ["", "{", "null", "[]", "5", '"text"']) {
      expect(upgradeState("alert", text, SCHEMA_VERSION), text).toEqual(CORRUPT);
    }
    expect(upgrade("alert", { ...example("alert"), doc: "{" })).toEqual(CORRUPT);
    for (const column of ["conditions", "always_actions", "choices"]) {
      expect(upgrade("rule", { ...example("rule"), [column]: '[{"weight' }), column).toEqual(CORRUPT);
    }
    expect(upgrade("widget", { ...example("widget"), settings: "{" })).toEqual(CORRUPT);
    // What `readSettings` keeps of a broken setting.
    expect(upgrade("settings", { unreadable: "{" })).toEqual(CORRUPT);
  });

  it("lesbares JSON ohne die nötige Form ergibt corrupt", () => {
    expect(upgrade("alert", { ...example("alert"), doc: '{"v":2}' })).toEqual(CORRUPT);
    expect(upgrade("rule", { ...example("rule"), choices: '[{"weight_pct":100}]' })).toEqual(CORRUPT);
    expect(upgrade("rule", { ...example("rule"), conditions: "[]" })).toEqual(CORRUPT);
    expect(upgrade("list", { ...example("list"), members: [["gast-a", "gast_a"]] })).toEqual(CORRUPT);
    expect(upgrade("list_members", { ...example("list_members"), user_ids: [5] })).toEqual(CORRUPT);
    expect(upgrade("rule_order", { record_ids: "regel-bits" })).toEqual(CORRUPT);
    expect(upgrade("counter", { ...example("counter"), value: "viel" })).toEqual(CORRUPT);
    for (const places of [undefined, "main", ["main"], [["main", 3, 5]], [[1, 3, 5, 29]], [["main", 3, 5, "29"]]]) {
      expect(upgrade("widget", { ...example("widget"), places }), JSON.stringify(places)).toEqual(CORRUPT);
    }
    for (const kind of ["alert", "rule", "list", "list_members", "rule_order", "counter", "media", "widget", "overlay"] as const) {
      expect(upgrade(kind, {}), kind).toEqual(CORRUPT);
    }
  });

  it("eine Elementart ohne Rückweg stürzt nicht ab", () => {
    for (const kind of ["webhook_target", "link", "später"] as ChangeElementKind[]) {
      expect(upgrade(kind, { name: "x" }), kind).toEqual(CORRUPT);
    }
  });

  it("lehnt neuere, zu alte und ungültige Versionen ab, ohne den Stand zu deuten", () => {
    for (const version of [SCHEMA_VERSION + 1, FIRST_VERSION - 1, 0, FIRST_VERSION + 0.5, Number.NaN]) {
      expect(upgrade("alert", example("alert"), version), String(version)).toEqual(OLD_FORMAT);
      expect(upgradeState("alert", "{", version), String(version)).toEqual(OLD_FORMAT);
    }
  });

  it("nennt in Alerts von vor Version 22 die erste Szene, wenn der Stand Plätze nennt", () => {
    const main = ["main", null, null, null, 1];
    const [off, before, after] = [["main", null, null, null, 0], ["irl", 5, 60.5, 30, 1], ["pause", 1, 2, 3, 0]];
    const placesOf = (places: unknown, version: number): unknown => {
      const result = upgrade("alert", { ...example("alert"), places }, version);
      return result.ok ? result.state.places : result;
    };
    for (const version of [19, 20, 21]) {
      expect(placesOf([], version), String(version)).toEqual([main]);
      expect(placesOf([before, after], version), String(version)).toEqual([before, main, after]);
      expect(placesOf([before, off], version), String(version)).toEqual([before, off]);
      // Nothing was known of scenes: the places of today stay.
      expect(placesOf(undefined, version), String(version)).toBeUndefined();
    }
    // Since then no row means that the alert is not in the first scene.
    expect(placesOf([], 22)).toEqual([]);
    expect(placesOf([before], 22)).toEqual([before]);
  });

  it("lehnt Plätze mit kaputten Einträgen ab, statt zu werfen", () => {
    for (const places of [[null], [["irl", 1, 2, 3, 1], null], [null, null], [5, "main"]]) {
      expect(upgrade("alert", { ...example("alert"), places }, 21), JSON.stringify(places)).toEqual(OLD_FORMAT);
      expect(upgrade("alert", { ...example("alert"), places }), JSON.stringify(places)).toEqual(CORRUPT);
    }
  });

  describe("mit späteren Versionen", () => {
    const later = SCHEMA_VERSION + 3;
    const label = (suffix: string): StateUpgrade["upgrade"] =>
      (kind, row) => kind === "counter" ? { ...row, label: `${String(row.label)}${suffix}` } : row;
    const steps: StateUpgrade[] = [{ version: SCHEMA_VERSION + 1, upgrade: label("+1") }, { version: later, upgrade: label("+3") }];
    const run = (kind: ChangeElementKind, row: unknown, version: number, list = steps): ReturnType<typeof upgradeState> =>
      upgradeState(kind, JSON.stringify(row), version, { version: later, steps: list });

    it("geht nur die Schritte nach der gespeicherten Version, der Reihe nach", () => {
      expect(run("counter", example("counter"), SCHEMA_VERSION)).toMatchObject({ ok: true, state: { label: "Jubel+1+3" } });
      expect(run("counter", example("counter"), SCHEMA_VERSION + 1)).toMatchObject({ ok: true, state: { label: "Jubel+3" } });
      expect(run("counter", example("counter"), later)).toMatchObject({ ok: true, state: { label: "Jubel" } });
      expect(run("alert", example("alert"), SCHEMA_VERSION)).toEqual({ ok: true, state: example("alert") });
    });

    it("meldet old_format, wenn ein Schritt nicht umwandeln kann oder die Form nicht passt", () => {
      const failing = (result: Record<string, unknown> | null): StateUpgrade[] => [{ version: later, upgrade: () => result }];
      expect(run("counter", example("counter"), SCHEMA_VERSION, failing(null))).toEqual(OLD_FORMAT);
      expect(run("counter", example("counter"), SCHEMA_VERSION, failing({}))).toEqual(OLD_FORMAT);
    });

    it("eine fehlende JSON-Spalte ist corrupt, außer sie kam erst später dazu", () => {
      const withoutDoc = example("alert");
      delete withoutDoc.doc;
      expect(run("alert", withoutDoc, SCHEMA_VERSION)).toEqual(CORRUPT);
      expect(run("alert", { ...withoutDoc, doc: null }, SCHEMA_VERSION)).toEqual(CORRUPT);
      const adding: StateUpgrade[] = [{ version: SCHEMA_VERSION + 1, jsonColumns: { alert: ["extra"] },
        upgrade: (_kind, row) => ({ ...row, extra: "{}" }) }];
      expect(run("alert", example("alert"), SCHEMA_VERSION, adding)).toMatchObject({ ok: true, state: { extra: "{}" } });
      expect(run("alert", example("alert"), SCHEMA_VERSION + 1, adding)).toEqual(CORRUPT);
      expect(run("alert", { ...example("alert"), extra: "{" }, SCHEMA_VERSION + 1, adding)).toEqual(CORRUPT);
    });

    it("gibt keinem Schritt defektes JSON", () => {
      const never: StateUpgrade[] = [{ version: later, upgrade: () => { throw new Error("called"); } }];
      expect(run("alert", { ...example("alert"), doc: "{" }, SCHEMA_VERSION, never)).toEqual(CORRUPT);
    });
  });
});
