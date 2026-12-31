import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { signLink, signSceneLink } from "../../src/crypto";
import { addOverlay, openPage, placeAlert, removeOverlay, type OverlayPage, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, addManager, call, check, lastSeq, manageChannels, newAlert, sockets, sql, testEnv, type Channel, type Json, type Person
} from "./restore-fixtures";
import {
  addPlace, exported, exportOf, importInto, newWidget, PLACE, show, unplace, widgets, withoutReconciliation, placeWidget
} from "./widget-fixtures";

// Scenes in an export, and what an import makes of them.

/** Every alert of the channel lies in the first scene, is on there and lies nowhere else. */
const expectOnlyInMain = async (channel: Channel): Promise<void> => {
  const rows = await sql(channel, `SELECT overlay, x, y, sw, "on" FROM alert LEFT JOIN overlay_alert ON alert_record_id = record_id`);
  expect(rows).toEqual((await sql(channel, "SELECT id FROM alert")).map(() => ({ overlay: "main", x: null, y: null, sw: null, on: 1 })));
};

manageChannels();
withoutReconciliation();

const IRL = { name: "IRL", w: 1080, h: 1920 };
const PAUSE = { name: "Pause", w: 1000, h: 500 };
const PAUSE_SIZE = { w: PAUSE.w, h: PAUSE.h };
const MAIN = { key: "main", name: "Hauptszene" };

const accepted = async (result: Promise<{ status: number; body: Json }>): Promise<Json> => {
  const { status, body } = await result;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;
const nameMain = (channel: Channel, name: string): Promise<Json[]> =>
  sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('overlay_main_name', ?)", name);
const scenes = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM overlay ORDER BY id");
const sceneOf = async (channel: Channel, name: string): Promise<Json> => {
  const row = (await scenes(channel)).find((scene) => scene.name === name);
  expect(row, name).toBeDefined();
  return row!;
};
const alertCalled = (body: Json, name: string): Json => (body.alerts as Json[]).find((alert) => alert.name === name)!;
/** Everything an import can change, and the history. */
const everything = async (channel: Channel): Promise<Json> => Object.fromEntries(await Promise.all(
  ["overlay", "overlay_alert", "alert", "rule", "widget", "widget_place", "widget_live", "widget_live_overlay", "user_list", "list_member",
    "counter", "kv", "change_entry", "change_element"]
    .map(async (table) => [table, await sql(channel, `SELECT * FROM ${table}`)] as const)));
/** An export with the names of the scenes for their keys and without the ids of the rules, so that two channels can be compared. */
const semantic = (body: Json): Json => {
  let text = JSON.stringify(body);
  for (const { key, name } of (body.overlays ?? []) as Json[]) if (key !== "main") text = text.replaceAll(key as string, `<${name as string}>`);
  const value = JSON.parse(text) as Json;
  for (const rule of value.rules as Json[]) delete rule.id;
  for (const { places } of [...value.alerts as Json[], ...(value.widgets ?? []) as Json[]]) {
    (places as Json[] | undefined)?.sort((one, other) => (one.overlay as string) < (other.overlay as string) ? -1 : 1);
  }
  return value;
};

async function takeBack(channel: Channel, seq: number, by: Person = channel): Promise<void> {
  const request = { seqs: [seq], remove_imported: [{ seq }] };
  const plan = await call(channel, "POST", "/changes/restore/plan", request, by);
  expect(plan.applicable, JSON.stringify(plan)).toBe(true);
  await call(channel, "POST", "/changes/restore", { ...request, plan_id: plan.plan_id }, by);
}

interface Setup { channel: Channel; irl: TestOverlay; pause: TestOverlay; dance: Json; raid: Json; widget: Json }

/**
 * The first scene is called „Stream“. „Tanz“ is off there, on in „IRL“ at its own place and off in „Pause“, where it keeps
 * one. „Raid“ is on in „Pause“ without a place of its own. The widget is only in „IRL“.
 */
async function setup(): Promise<Setup> {
  const channel = await addChannel();
  await nameMain(channel, "Stream");
  const [irl, pause] = [await addOverlay(channel.id, IRL), await addOverlay(channel.id, PAUSE)];
  const [dance, raid] = [await newAlert(channel, "Tanz"), await newAlert(channel, "Raid 2")];
  await placeAlert(channel.id, "main", dance.id as number, { on: false });
  await placeAlert(channel.id, irl.key, dance.id as number, { x: 5, y: 60.5, sw: 30 });
  await placeAlert(channel.id, pause.key, dance.id as number, { on: false, x: 1, y: 2, sw: 3 });
  await placeAlert(channel.id, pause.key, raid.id as number);
  const widget = await newWidget(channel);
  await sql(channel, "DELETE FROM widget_place");
  await addPlace(channel, widget, irl.key);
  return { channel, irl, pause, dance, raid, widget };
}

/** Opens a page of a scene, by its link id or for the first scene. */
async function pageOf(channel: Channel, linkId: string | null, caps = ["widgets"]): Promise<OverlayPage> {
  const token = linkId ? await signSceneLink(testEnv.LINK_KEY!, channel.id, linkId)
    : await signLink(testEnv.LINK_KEY!, channel.id, "o", (await channel.rpc.getLinkGenerations!() as { overlay: number }).overlay);
  const page = await openPage((request) => env.CHANNEL.getByName(channel.id).fetch(request), token, { caps });
  sockets.add(page.socket);
  await settle(channel, page);
  return page;
}
async function settle(channel: Channel, ...pages: OverlayPage[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    await channel.rpc.drainBackgroundWorkForTest!();
    for (const page of pages) await page.settle();
  }
}
/** Plays the alert once, and returns what each page got of it. */
async function played(channel: Channel, alertName: string, ...pages: OverlayPage[]): Promise<Json[][]> {
  const alert = ((await call(channel, "GET", "/alerts")).alerts as Json[]).find(({ name }) => name === alertName)!;
  await channel.rpc.setFetchFixturesForTest!([{ path: "/helix/users", body: { data: [] } }]);
  await call(channel, "POST", "/test", { type: "channel.cheer", force_alert_id: alert.id });
  await channel.rpc.processQueuedAlertForTest!();
  await settle(channel, ...pages);
  return pages.map((page) => page.messages.filter(({ t }) => t === "alert") as Json[]);
}

/**
 * What version 0.11.0 takes, written down from its `config-import.ts`, `config-transfer.ts` and `widgets.ts`: that is what an
 * export has to keep to as long as it needs no scenes, so it must not be read from the code of today.
 */
function refusedBy0110(body: Json): string[] {
  const top = ["format", "version", "rules", "alerts", "lists", "counters", "webhook_targets", "media", "widgets", "settings"];
  const rule = ["id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s", "cooldown_scope",
    "priority", "is_fallback", "is_legacy_fallback", "include_gifts", "always_actions", "choices", "tts_user_text"];
  const unknown = (item: Json, known: string[]): string[] => Object.keys(item).filter((key) => !known.includes(key));
  return [...unknown(body, top).map((key) => `${key}: unknown_key`),
    ...body.format === "alertwerk-channel-export" && body.version === 1 ? [] : ["version"],
    ...(body.rules as Json[]).flatMap((item) => unknown(item, rule)),
    // It would ignore more about an alert, and so lose it.
    ...(body.alerts as Json[]).flatMap((item) => unknown(item, ["id", "name", "doc"])),
    ...((body.widgets ?? []) as Json[]).flatMap((item) => {
      const places = item.places as Json[];
      return [...unknown(item, ["kind", "name", "settings", "places"]),
        ...["hot_words", "text_image"].includes(item.kind as string) ? [] : ["widget_kind_unknown"],
        ...places.some(({ overlay }) => overlay === "main") ? [] : ["main_required"],
        ...places.length > 10 ? ["place_limit"] : [],
        ...places.flatMap((place) => unknown(place, ["overlay", "x", "y", "sw"]))];
    })];
}

describe("Export", () => {
  it("nennt die Szenen, je Alert Platz und Zustand und je Widget die Plätze", async () => {
    const { channel, irl, pause } = await setup();
    const body = await exportOf(channel);
    expect(body.version).toBe(1);
    expect(body.overlays).toEqual([{ key: "main", name: "Stream" }, { key: irl.key, ...IRL }, { key: pause.key, ...PAUSE }]);
    const sorted = (places: Json[]): Json[] => [...places].sort((a, b) => (a.overlay as string) < (b.overlay as string) ? -1 : 1);
    expect(sorted(alertCalled(body, "Tanz").places)).toEqual(sorted([{ overlay: "main", on: false },
      { overlay: irl.key, x: 5, y: 60.5, sw: 30, on: true }, { overlay: pause.key, x: 1, y: 2, sw: 3, on: false }]));
    expect(alertCalled(body, "Raid 2").places).toEqual([{ overlay: pause.key, on: true }]);
    const others = (body.alerts as Json[]).filter(({ name }) => name !== "Tanz" && name !== "Raid 2");
    expect(others.length).toBeGreaterThan(0);
    for (const alert of others) expect(alert.places).toEqual([]);
    expect((body.widgets as Json[])[0]!.places).toEqual([{ overlay: irl.key, x: 1, y: 2, sw: 3 }]);
  });

  it("lässt aus, was in einer unbekannten Szene liegt oder zu einem gelöschten Alert gehört", async () => {
    const { channel, irl, pause, widget } = await setup();
    await addPlace(channel, widget, "gibt-es-nicht");
    await sql(channel, "INSERT INTO overlay_alert (overlay, alert_record_id, \"on\") VALUES (?, 'gelöscht', 1)", pause.key);
    await removeOverlay(channel.id, irl.key);
    const body = await exportOf(channel);
    expect((body.overlays as Json[]).map(({ name }) => name)).toEqual(["Stream", "Pause"]);
    expect((body.widgets as Json[])[0]!.places).toEqual([]);
    expect(alertCalled(body, "Tanz").places).toHaveLength(2);
    for (const key of [irl.key, "gibt-es-nicht", "gelöscht"]) expect(JSON.stringify(body)).not.toContain(key);
  });

  it("mit nur der ersten Szene ist er wie bisher und hält den Vertrag von 0.11.0 ein", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    await placeWidget(channel, await newWidget(channel), "main", PLACE);
    const before = await exportOf(channel);
    expect(refusedBy0110(before)).toEqual([]);
    expect(Object.keys(before)).toEqual(["format", "version", "rules", "alerts", "lists", "counters", "webhook_targets", "media",
      "widgets", "settings"]);
    expect(alertCalled(before, "Tanz")).toEqual({ id: alert.id, name: "Tanz", doc: alert.doc });
    expect(before.widgets).toMatchObject([{ places: [{ overlay: "main", ...PLACE }] }]);

    // None of this makes a scene: the default as its written name, a row that says what holds anyway, and what a scene left behind.
    await nameMain(channel, "Hauptszene");
    await placeAlert(channel.id, "main", alert.id as number, { on: true, x: 1, y: 2, sw: 3 });
    const gone = await addOverlay(channel.id, IRL);
    await placeAlert(channel.id, gone.key, alert.id as number, { x: 1, y: 2, sw: 3 });
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) SELECT id, ?, 1, 2, 3 FROM widget", gone.key);
    await sql(channel, "INSERT INTO overlay_alert (overlay, alert_record_id, \"on\") VALUES ('main', 'gelöscht', 0)");
    await removeOverlay(channel.id, gone.key);
    expect(await exportOf(channel)).toEqual(before);
  });

  it.each<[string, (channel: Channel) => Promise<unknown>]>([
    ["eine weitere Szene", (channel) => addOverlay(channel.id, IRL)],
    ["ein eigener Name der ersten Szene", (channel) => nameMain(channel, "Stream")],
    ["ein in der ersten Szene ausgeschalteter Alert", async (channel) =>
      placeAlert(channel.id, "main", (await newAlert(channel, "Tanz")).id as number, { on: false })],
    ["ein Widget ohne Platz in der ersten Szene", async (channel) => unplace(channel, await newWidget(channel))]
  ])("braucht die Szenen: %s", async (_what, prepare) => {
    const channel = await addChannel();
    await prepare(channel);
    const body = await exportOf(channel);
    expect((body.overlays as Json[])[0]).toEqual({ key: "main", name: expect.any(String) });
    for (const alert of body.alerts as Json[]) expect(alert.places).toEqual(expect.any(Array));
    // Refused as a whole and for a clear reason.
    expect(refusedBy0110(body)[0]).toBe("overlays: unknown_key");
    // And this version takes it back.
    await accepted(importInto(channel, body));
    expect(semantic(await exportOf(channel))).toEqual(semantic(body));
  });
});

describe("Import", () => {
  it("bringt drei Szenen ohne Verlust in einen anderen Kanal und zurück", async () => {
    const [{ channel: source }, target] = [await setup(), await addChannel()];
    const body = await exportOf(source);
    const result = await accepted(importInto(target, body));
    expect(result).toMatchObject({ imported: { overlays: 3, widgets: 1 }, skipped: { widgets: [], places: [] } });
    const copy = await exportOf(target);
    expect(semantic(copy)).toEqual(semantic(body));
    // Scenes of its own, with an address of its own.
    const [there, here] = [await scenes(source), await scenes(target)];
    for (const column of ["record_id", "link_id"]) {
      expect(new Set([...there, ...here].map((row) => row[column])).size, column).toBe(4);
    }
    await accepted(importInto(source, copy));
    expect(semantic(await exportOf(source))).toEqual(semantic(body));
    expect(await scenes(source)).toEqual(there);
  });

  it("nach zweimaligem Import nennen die Alerts ihre Plätze, die Zeilen der ersetzten Alerts bleiben", async () => {
    const [{ channel: source }, channel] = [await setup(), await addChannel()];
    const body = await exportOf(source);
    await accepted(importInto(channel, body));
    const placed = async (): Promise<Json[]> => sql(channel, "SELECT alert_record_id, overlay FROM overlay_alert ORDER BY 1, 2");
    const replaced = await placed();
    expect(replaced).not.toEqual([]);
    await accepted(importInto(channel, body));
    const [irl, pause] = [await sceneOf(channel, "IRL"), await sceneOf(channel, "Pause")];

    const dance = ((await call(channel, "GET", "/alerts")).alerts as Json[]).find(({ name }) => name === "Tanz")!;
    expect(dance.places).toEqual([{ overlay: "main", on: false, place: null },
      { overlay: irl.record_id, on: true, place: { x: 5, y: 60.5, sw: 30 } },
      { overlay: pause.record_id, on: false, place: { x: 1, y: 2, sw: 3 } }]);
    expect((await call(channel, "GET", `/alerts/${String(dance.id)}`)).places).toEqual(dance.places);
    expect(await placed()).toEqual(expect.arrayContaining(replaced));
  });

  it("„main“ ist immer die erste Szene, gleich wie sie heißt, und bekommt den Namen der Sicherung", async () => {
    const channel = await addChannel();
    await nameMain(channel, "Stream");
    const body = await exportOf(channel);
    await nameMain(channel, "Ganz anders");
    // The name the first scene has today is free for another one then.
    await accepted(importInto(channel, { ...body, overlays: [{ key: "main", name: " Stream " }, { key: "x", ...IRL, name: "Ganz anders" }] }));
    expect(await kv(channel, "overlay_main_name")).toBe("Stream");
    expect(await scenes(channel)).toMatchObject([{ name: "Ganz anders" }]);
    const page = await pageOf(channel, null);
    const [name] = (await call(channel, "GET", "/alerts")).alerts.map((alert: Json) => alert.name as string);
    expect((await played(channel, name, page))[0]).toHaveLength(1);
  });

  it("eine gleichnamige Szene behält ihre Adresse und bekommt die neue Größe, eine fehlende wird angelegt", async () => {
    const { channel: source } = await setup();
    const body = await exportOf(source);
    const channel = await addChannel();
    const irl = await addOverlay(channel.id, { name: "IRL", w: 300, h: 400 });
    const same = await addOverlay(channel.id, { name: "Andere", w: 640, h: 480 });
    const [irlBefore, sameBefore] = await scenes(channel);
    await accepted(importInto(channel, body));
    expect(await sceneOf(channel, "IRL")).toEqual({ ...irlBefore, ...IRL, revision: 2, updated_at: expect.any(Number) });
    expect(await sceneOf(channel, "Andere")).toEqual(sameBefore);
    expect(await sceneOf(channel, "Pause")).toMatchObject({ ...PAUSE, revision: 1, link_id: expect.stringMatching(/./u) });
    expect(await scenes(channel)).toHaveLength(3);

    // The places follow to the scene of this channel, and the new alerts are off in the one nobody named.
    const dance = (await sql(channel, "SELECT record_id FROM alert WHERE name = 'Tanz'"))[0]!.record_id as string;
    const pause = await sceneOf(channel, "Pause");
    expect((await sql(channel, `SELECT overlay, x, y, sw, "on" FROM overlay_alert WHERE alert_record_id = ? ORDER BY "on" DESC, x`, dance)))
      .toEqual([{ overlay: irl.key, x: 5, y: 60.5, sw: 30, on: 1 }, { overlay: "main", x: null, y: null, sw: null, on: 0 },
        { overlay: pause.record_id, x: 1, y: 2, sw: 3, on: 0 }]);
    expect(await sql(channel, "SELECT * FROM overlay_alert WHERE overlay = ?", same.key)).toEqual([]);
    expect(await sql(channel, "SELECT overlay FROM widget_place")).toEqual([{ overlay: irl.key }]);

    // The same again changes no scene.
    const now = await scenes(channel);
    await accepted(importInto(channel, body));
    expect(await scenes(channel)).toEqual(now);
    expect(await sql(channel, "SELECT * FROM change_element WHERE seq = ? AND element_kind = 'overlay'", await lastSeq(channel))).toEqual([]);
  });

  it("eine Sicherung ohne Szenen schaltet alle Alerts nur in der ersten ein und lässt die Szenen stehen", async () => {
    const old = await exportOf(await addChannel());
    expect(old).not.toHaveProperty("overlays");
    const { channel } = await setup();
    const before = await scenes(channel);
    await accepted(importInto(channel, old));
    expect(await scenes(channel)).toEqual(before);
    expect(await kv(channel, "overlay_main_name")).toBe("Stream");
    await expectOnlyInMain(channel);

    // Such a file with places was made by hand: they mean nothing without the scenes.
    const [first, ...rest] = old.alerts as Json[];
    const { skipped } = await accepted(importInto(channel, { ...old,
      alerts: [{ ...first, places: [{ overlay: "main", on: false }, { overlay: "x", on: true }] }, ...rest] }));
    expect(skipped).toEqual({ widgets: [], places: ["main", "x"].map((overlay) => ({ kind: "alert", name: first!.name, overlay })) });
    await expectOnlyInMain(channel);
  });

  it("lässt Plätze in unbekannten Szenen und Widgets unbekannter Art weg und nennt sie", async () => {
    const channel = await addChannel();
    const body = await exportOf(channel);
    const [first, ...rest] = body.alerts as Json[];
    const { skipped, imported } = await accepted(importInto(channel, { ...body, overlays: [MAIN],
      alerts: [{ ...first, places: [{ overlay: "weg", x: 1, y: 2, sw: 3, on: true }] }, ...rest],
      widgets: [exported({ places: [{ overlay: "main", ...PLACE }, { overlay: "weg", ...PLACE }] }),
        { kind: "poll", name: "Umfrage", settings: 5, places: "?", more: true }] }));
    expect(imported).toMatchObject({ widgets: 1, overlays: 1 });
    expect(skipped).toEqual({ widgets: [{ name: "Umfrage", kind: "poll" }],
      places: [{ kind: "alert", name: first!.name, overlay: "weg" }, { kind: "widget", name: "Importiert", overlay: "weg" }] });
    await expectOnlyInMain(channel);
    expect(await sql(channel, "SELECT overlay FROM widget_place")).toEqual([{ overlay: "main" }]);
    expect(await widgets(channel)).toHaveLength(1);
  });

  it("nimmt ein Widget ohne Platz in der ersten Szene", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id, IRL);
    const body = { ...await exportOf(channel), widgets: [exported({ places: [{ overlay: irl.key, ...PLACE }] })] };
    await accepted(importInto(channel, body));
    expect(await sql(channel, "SELECT overlay, x FROM widget_place")).toEqual([{ overlay: irl.key, x: PLACE.x }]);
  });

  it("legt bis zu 20 Szenen an und keine mehr", async () => {
    const channel = await addChannel();
    const body = await exportOf(channel);
    const list = (from: number, count: number): Json[] =>
      Array.from({ length: count }, (_, index) => ({ key: `s${String(from + index)}`, ...IRL, name: `Szene ${String(from + index)}` }));
    await accepted(importInto(channel, { ...body, overlays: [MAIN, ...list(0, 18)] }));
    expect(await scenes(channel)).toHaveLength(18);
    const before = await everything(channel);
    // Those it knows do not count twice, those it does not name count as well.
    for (const overlays of [[MAIN, ...list(0, 20)], [MAIN, ...list(50, 2)]]) {
      expect(await importInto(channel, { ...body, counters: [], overlays })).toEqual({ status: 409, body: { error: "overlay_limit" } });
    }
    expect(await everything(channel)).toEqual(before);
    await accepted(importInto(channel, { ...body, overlays: [MAIN, ...list(17, 2)] }));
    expect(await scenes(channel)).toHaveLength(19);
  });

  const scene = { key: "x", ...IRL };
  it.each<[string, Json, string, string]>([
    ["keine Liste", { overlays: {} }, "overlays", "array_required"],
    ["keine erste Szene", { overlays: [scene] }, "overlays", "main_required"],
    ["eine Zeile, die keine ist", { overlays: [MAIN, "IRL"] }, "overlays[1]", "shape"],
    ["ein unbekannter Schlüssel", { overlays: [MAIN, { ...scene, link_id: "geheim" }] }, "overlays[1].link_id", "unknown_key"],
    ["eine Größe für die erste Szene", { overlays: [{ ...MAIN, w: 800 }] }, "overlays[0].w", "unknown_key"],
    ["kein Schlüssel", { overlays: [MAIN, { ...scene, key: "" }] }, "overlays[1].key", "text"],
    ["ein zu langer Schlüssel", { overlays: [MAIN, { ...scene, key: "x".repeat(41) }] }, "overlays[1].key", "text"],
    ["ein Schlüssel zweimal", { overlays: [MAIN, scene, { ...scene, name: "B" }] }, "overlays[2].key", "duplicate"],
    ["die erste Szene zweimal", { overlays: [MAIN, { key: "main", name: "B" }] }, "overlays[1].key", "duplicate"],
    ["kein Name", { overlays: [MAIN, { ...scene, name: " " }] }, "overlays[1].name", "text"],
    ["ein zu langer Name", { overlays: [{ ...MAIN, name: "x".repeat(41) }] }, "overlays[0].name", "text"],
    ["ein Name zweimal", { overlays: [MAIN, scene, { ...scene, key: "y", name: "IRL " }] }, "overlays[2].name", "duplicate"],
    ["der Name der ersten Szene", { overlays: [scene, { key: "main", name: "IRL" }] }, "overlays[0].name", "duplicate"],
    ["ein Name der ersten Szene, den hier schon eine andere hat", { overlays: [{ ...MAIN, name: "Belegt" }, scene] }, "overlays[0].name", "duplicate"],
    ["eine zu kleine Szene", { overlays: [MAIN, { ...scene, w: 199 }] }, "overlays[1].w", "range"],
    ["eine Größe mit Komma", { overlays: [MAIN, { ...scene, h: 500.5 }] }, "overlays[1].h", "range"],
    ["ein Schlüssel, der ein Objekt ist", { overlays: [MAIN, { ...scene, key: { toString: 1 } }] }, "overlays[1].key", "text"],
    ["eine Breite, die ein Objekt ist", { overlays: [MAIN, { ...scene, w: { toString: 1 } }] }, "overlays[1].w", "range"],
    ["eine Höhe, die ein Objekt ist", { overlays: [MAIN, { ...scene, h: { toString: 1 } }] }, "overlays[1].h", "range"]
  ])("ein Fehler in den Szenen ändert nichts: %s", async (_what, more, field, code) => {
    const channel = await addChannel();
    await addOverlay(channel.id, { name: "Belegt" });
    const body = { ...await exportOf(channel), counters: [{ name: "neu", label: "Neu", value: 1, goal: null }], ...more };
    const before = await everything(channel);
    const result = await importInto(channel, body);
    expect(result).toMatchObject({ status: 400, body: { error: "validation_failed" } });
    expect(result.body.fields).toEqual([{ field, code }]);
    expect(await everything(channel)).toEqual(before);
  });

  it.each<[string, unknown, string, string]>([
    ["keine Liste", { main: false }, "places", "array_required"],
    ["kein Zustand", [{ overlay: "x" }], "places[0]", "range"],
    ["nur ein halber Platz", [{ overlay: "x", x: 5, on: true }], "places[0]", "range"],
    ["ein Platz außerhalb", [{ overlay: "x", x: 5, y: 5, sw: 0, on: true }], "places[0]", "range"],
    ["ein Platz in der ersten Szene, der im Alert steht", [{ overlay: "main", x: 5, y: 5, sw: 9, on: false }], "places[0]", "range"],
    ["eine Szene zweimal", [{ overlay: "x", on: true }, { overlay: "x", on: false }], "places[1].overlay", "duplicate"],
    ["keine Szene", [{ on: true }], "places[0].overlay", "text"],
    ["zu viele", Array.from({ length: 21 }, (_, index) => ({ overlay: `s${String(index)}`, on: true })), "places", "place_limit"]
  ])("ein Fehler in den Plätzen eines Alerts ändert nichts: %s", async (_what, places, field, code) => {
    const channel = await addChannel();
    const body = await exportOf(channel);
    const [first, ...rest] = body.alerts as Json[];
    const before = await everything(channel);
    const result = await importInto(channel, { ...body, overlays: [MAIN, scene], alerts: [{ ...first, places }, ...rest] });
    expect(result.status).toBe(400);
    expect(result.body.fields).toEqual([{ field: `alerts[0].${field}`, code }]);
    expect(await everything(channel)).toEqual(before);
  });

  it("ein Fehler mittendrin oder ein voller Verlauf lässt alles unverändert", async () => {
    const { channel: source } = await setup();
    const body = await exportOf(source);
    const channel = await addChannel();
    await addOverlay(channel.id, { name: "IRL", w: 300, h: 400 });
    const before = await everything(channel);
    // Only noticed in the transaction, after the scenes were written.
    expect(await importInto(channel, { ...body, settings: { ...body.settings, timezone: "Nirgendwo" } }))
      .toMatchObject({ status: 400, body: { error: "validation_failed", fields: [{ field: "settings", code: "invalid" }] } });
    expect(await everything(channel)).toEqual(before);
    await sql(channel, "CREATE TRIGGER voll BEFORE INSERT ON change_element WHEN NEW.element_name = 'Pause' BEGIN SELECT RAISE(ABORT, 'voll'); END");
    expect((await importInto(channel, body)).status).toBeGreaterThanOrEqual(500);
    await sql(channel, "DROP TRIGGER voll");
    expect(await everything(channel)).toEqual(before);
  });

  it("kein Text verrät eine Kennung: Sicherung, Antwort und Verlauf", async () => {
    const { channel, irl, pause } = await setup();
    const body = await exportOf(channel);
    const answer = await accepted(importInto(channel, { ...body,
      overlays: [...(body.overlays as Json[]).map((item) => item.name === "IRL" ? { ...item, w: 720 } : item), { key: "x", ...IRL, name: "Neu" }] }));
    const seq = await lastSeq(channel);
    const linkIds = [irl.linkId, pause.linkId, (await sceneOf(channel, "Neu")).link_id as string];
    const text = JSON.stringify([body, answer, await exportOf(channel), await sql(channel, "SELECT * FROM change_element"),
      await call(channel, "GET", "/changes"), await call(channel, "GET", `/changes/${String(seq)}`),
      await check(channel, [seq], { remove_imported: [{ seq }] })]);
    for (const linkId of linkIds) expect(text).not.toContain(linkId);
    expect(text).not.toContain("link_id");
  });
});

describe("Verlauf eines Imports mit Szenen", () => {
  /** An import that renames the first scene, changes „IRL“, creates „Neu“ and leaves „Pause“ alone. */
  async function imported(): Promise<Setup & { seq: number; before: Json }> {
    const test = await setup();
    const body = await exportOf(test.channel);
    const before = { export: semantic(body), scenes: await scenes(test.channel),
      places: await sql(test.channel, "SELECT * FROM overlay_alert ORDER BY alert_record_id, overlay") };
    const [, irl] = body.overlays as Json[];
    const added = { key: "neu", ...PAUSE, name: "Neu" };
    await accepted(importInto(test.channel, { ...body, overlays: [{ key: "main", name: "Umbenannt" }, { ...irl, w: 720, h: 1280 }, added],
      alerts: (body.alerts as Json[]).map((alert) => ({ ...alert, places: [{ overlay: "neu", on: true }] })),
      widgets: (body.widgets as Json[]).map((widget) => ({ ...widget, places: [{ overlay: "neu", ...PLACE }] })) }));
    return { ...test, seq: await lastSeq(test.channel), before };
  }

  it("ein Eintrag nennt angelegte und geänderte Szenen, sonst keine", async () => {
    const { channel, irl, seq } = await imported();
    expect(await sql(channel, "SELECT action FROM change_entry WHERE seq = ?", seq)).toEqual([{ action: "import" }]);
    const elements = ((await call(channel, "GET", `/changes/${String(seq)}`)).elements as Json[]).filter(({ kind }) => kind === "overlay");
    const added = await sceneOf(channel, "Neu");
    expect(elements).toMatchObject([
      { key: "main", name: "Stream", before: { name: "Stream" }, after: { name: "Umbenannt" } },
      { key: irl.key, name: "IRL", before: IRL, after: { w: 720, h: 1280 }, summary: { fields: ["h", "w"] } },
      { key: added.record_id, name: "Neu", before: null, after: { ...PAUSE, name: "Neu" } }]);
  });

  it("Manager nehmen ihn zurück: Geändertes kommt zurück, die angelegte Szene bleibt leer, der Link gilt weiter", async () => {
    const { channel, dance, pause, seq, before } = await imported();
    const page = await pageOf(channel, null);
    await takeBack(channel, seq, await addManager(channel));
    const added = await sceneOf(channel, "Neu");
    const rows = (await scenes(channel)).filter(({ name }) => name !== "Neu");
    expect(rows).toEqual((before.scenes as Json[]).map((row) =>
      ({ ...row, revision: expect.any(Number), updated_at: expect.any(Number) })));
    const now = semantic(await exportOf(channel));
    expect({ ...now, overlays: (now.overlays as Json[]).filter(({ name }) => name !== "Neu") }).toEqual(before.export);
    expect(await sql(channel, "SELECT 1 FROM alert JOIN overlay_alert ON alert_record_id = record_id WHERE overlay = ?", added.record_id as string))
      .toEqual([]);
    expect(await sql(channel, "SELECT 1 FROM widget_place WHERE overlay = ?", added.record_id as string)).toEqual([]);
    const places = await sql(channel, `SELECT overlay_alert.* FROM overlay_alert JOIN alert ON record_id = alert_record_id
      WHERE overlay <> ? ORDER BY alert_record_id, overlay`, added.record_id as string);
    expect(places).toEqual(before.places);

    // „Raid 2“ is on in the first scene and in „Pause“, „Tanz“ is off in both.
    const other = await pageOf(channel, pause.linkId);
    expect((await played(channel, "Raid 2", page, other)).map((alerts) => alerts.length)).toEqual([1, 1]);
    expect(places.filter((row) => row.alert_record_id === dance.record_id)).toHaveLength(3);
  });

  it("auch wenn das Importierte bleibt, kommen Name und Größe der geänderten Szenen zurück", async () => {
    const { channel, widget, seq, before } = await imported();
    // Hot Words may be there only once, and the imported one stays.
    const request = { seqs: [seq], exclude: [{ seq, kind: "widget", key: widget.record_id }] };
    const plan = await call(channel, "POST", "/changes/restore/plan", request);
    // The scene it created is no loss, so it is not named.
    expect((plan.elements as Json[]).filter(({ kind }) => kind === "overlay").map(({ name, status }) => [name, status]).sort())
      .toEqual([["IRL", "full"], ["Stream", "full"]]);
    await call(channel, "POST", "/changes/restore", { ...request, plan_id: plan.plan_id });
    expect(await kv(channel, "overlay_main_name")).toBe("Stream");
    expect((await scenes(channel)).map(({ name, w, h, link_id }) => [name, w, h, link_id]).slice(0, 2))
      .toEqual((before.scenes as Json[]).map(({ name, w, h, link_id }) => [name, w, h, link_id]));
    expect(await sceneOf(channel, "Neu")).toMatchObject(PAUSE_SIZE);
  });
});

describe("Seiten nach einem Import", () => {
  it("eine angelegte Szene ist sofort zu öffnen und bekommt ihre Alerts mit eigenem Token", async () => {
    const { channel: source } = await setup();
    const body = await exportOf(source);
    const channel = await addChannel();
    const order: string[] = [];
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as Record<"refreshOverlayTokens" | "nextWake", () => Promise<void>>;
      for (const name of ["refreshOverlayTokens", "nextWake"] as const) {
        const original = object[name].bind(object);
        vi.spyOn(object, name).mockImplementation(async () => { order.push(name); await original(); });
      }
    });
    await accepted(importInto(channel, body));
    expect(order.slice(-2)).toEqual(["refreshOverlayTokens", "nextWake"]);
    const linkOf = async (name: string): Promise<string> => (await sceneOf(channel, name)).link_id as string;
    const [main, irl, pause] = [await pageOf(channel, null), await pageOf(channel, await linkOf("IRL")), await pageOf(channel, await linkOf("Pause"))];
    const got = await played(channel, "Tanz", main, irl, pause);
    expect(got.map((alerts) => alerts.length)).toEqual([0, 1, 0]);
    expect(got[1]![0]!.scene.place).toEqual({ scene: { w: IRL.w, h: IRL.h }, x: 5, y: 60.5, sw: 30 });
  });

  it("eine geänderte Szene, die ein Widget zeigte, bekommt genau eine Nachricht mit der neuen Größe", async () => {
    const { channel, irl, pause, widget } = await setup();
    await show(channel, widget);
    const [page, other] = [await pageOf(channel, irl.linkId), await pageOf(channel, pause.linkId)];
    expect(page.messages.filter(({ t }) => t === "widgets").at(-1)).toMatchObject({ items: [{ id: widget.id }] });
    page.messages.length = 0;
    const body = await exportOf(channel);
    await accepted(importInto(channel, { ...body,
      overlays: (body.overlays as Json[]).map((item) => item.name === "IRL" ? { ...item, w: 720 } : item) }));
    await settle(channel, page, other);
    expect(page.messages.filter(({ t }) => t === "widgets")).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 720, h: 1920 }, items: [] }]);
  });

  it("Topfi bleibt in seiner Szene, und deren neue Größe erreicht ihre Seite", async () => {
    const { channel, irl } = await setup();
    await call(channel, "PUT", "/topfi/secrets",
      { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" });
    await call(channel, "PUT", "/topfi", { enabled: true });
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", irl.key);
    const topfi = await kv(channel, "topfi");
    const version = async (): Promise<number> => Number(await kv(channel, "topfi_overlay_config_version"));
    const page = await pageOf(channel, irl.linkId);
    const news = async (): Promise<Json[]> => {
      await settle(channel, page);
      return page.messages.splice(0).filter(({ t }) => t === "topfi_config") as Json[];
    };
    await news();
    const [body, before] = [await exportOf(channel), await version()];
    expect(JSON.stringify(body)).not.toMatch(/topfi\.example|widget-secret/u);
    const resized = (name: string): Json => ({ ...body,
      overlays: (body.overlays as Json[]).map((item) => item.name === name ? { ...item, h: 1280 } : item) });

    await accepted(importInto(channel, resized("Pause")));
    expect([await version(), await news()]).toEqual([before, []]);
    await accepted(importInto(channel, resized("IRL")));
    expect(await version()).toBe(before + 1);
    expect(await news()).toMatchObject([{ version: before + 1, scene: { w: IRL.w, h: 1280 } }]);
    // An export that does not know the scene leaves it there, and Topfi in it.
    await accepted(importInto(channel, { ...body, overlays: [{ key: "main", name: "Stream" }] }));
    expect(await kv(channel, "topfi")).toBe(topfi);
    expect(await sceneOf(channel, "IRL")).toMatchObject({ record_id: irl.key });
    expect(await version()).toBe(before + 1);
  });
});
