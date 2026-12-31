import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { hideWidget, sendWidgetData, sendWidgets, showWidget, shownWidgets } from "../../src/channel/widgets/live";
import { hideUnplacedWidgets, placedOverlays, shownOverlays } from "../../src/channel/widgets/scenes";
import { handleRequest } from "../../src/index";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE, WIDGET_PLACE_LIMIT } from "../../src/shared/widgets";
import { testActor } from "./actor";
import { widgetInFirstScene } from "./first-scene";
import { addOverlay, openPage, removeOverlay, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, call, check, identity, lastSeq, manageChannels, remove, send, sockets, sql, testEnv, type Channel, type Json
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  addPlace, changeWidget, exportOf, importInto, LOCAL_CHAT, newWidget, placeWidget, putWidgetInScene, SETTINGS, show, votesOf,
  widgets, withoutReconciliation, withoutWidgetTimer
} from "./widget-fixtures";

// One run of a widget in several scenes: where it is shown, what the pages of each scene get, and when the run ends.

manageChannels();
withoutReconciliation();

const [ANNA, BEN, MOD] = [uniqueTwitchId(), uniqueTwitchId(), uniqueTwitchId()];
/** Where `addPlace` puts a widget. */
const PLACE = { x: 1, y: 2, sw: 3 };
const PLACE_MOVED = { x: 20, y: 30, sw: 40 };
const MAIN_SIZE = { w: 1920, h: 1080 };
const IRL_SIZE = { w: 1080, h: 1920 };

const within = <T>(channel: Channel, run: (ctx: WidgetContext) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    run((instance as { widgetContext(): WidgetContext }).widgetContext()));
const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live ORDER BY widget_id");
const rows = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live_overlay ORDER BY widget_id, overlay");
const both = async (channel: Channel): Promise<[Json[], Json[]]> => [await live(channel), await rows(channel)];
const shownIn = (channel: Channel, widget: Json): Promise<string[]> =>
  within(channel, (ctx) => shownOverlays(ctx, widget.id as number, Date.now()).sort());
/** In one scene through the route that saves a scene, without one in all as the desk does. */
async function switchIn(channel: Channel, widget: Json, overlay: string | null, shown: boolean): Promise<unknown> {
  if (overlay === null) {
    return within(channel, (ctx) => shown ? showWidget(ctx, widget.id as number, Date.now())
      : (hideWidget(ctx, widget.id as number), { ok: true }));
  }
  const { status, body } = await putWidgetInScene(channel, widget, overlay, { shown });
  return status === 204 ? { ok: true } : { ok: false, error: body!.error, status };
}
const showIn = (channel: Channel, widget: Json, overlay: string | null = null): Promise<unknown> =>
  switchIn(channel, widget, overlay, true);
const hideIn = (channel: Channel, widget: Json, overlay: string | null = null): Promise<unknown> =>
  switchIn(channel, widget, overlay, false);
/** The words that each person has been counted for, in the round in memory. */
const votes = (channel: Channel): Promise<unknown> => within(channel, ({ runtime }) => runtime.round && votesOf(runtime.round));

/** Sets the clock that the channel reads. */
function clock(): { start: number; at(ms: number): void } {
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  return { start, at: (ms) => { now.mockReturnValue(start + ms); } };
}

let sequence = 0;
function write(channel: Channel, person: string, text: string): Promise<unknown> {
  sequence += 1;
  return channel.rpc.ingest!("channel.chat.message", "1", `nachricht-${String(sequence)}`, Date.now(), {
    broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
    chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${String(sequence)}`,
    message_type: "text", message: { text, fragments: [{ type: "text", text }] },
    badges: person === MOD ? [{ set_id: "moderator", id: "1", info: "" }] : [], color: null, cheer: null, reply: null,
    channel_points_custom_reward_id: null, source_broadcaster_user_id: null });
}

interface Setup { channel: Channel; irl: TestOverlay; gaming: TestOverlay; widget: Json }

/** Hot Words in the first scene and in „IRL“; „Gaming“ is there without it. Counts are neither sent nor saved by themselves. */
async function setup(): Promise<Setup> {
  const channel = await addChannel();
  await withoutWidgetTimer(channel);
  const widget = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1 } });
  const irl = await addOverlay(channel.id, { name: "IRL", ...IRL_SIZE });
  const gaming = await addOverlay(channel.id, { name: "Gaming" });
  await addPlace(channel, widget, irl.key);
  return { channel, irl, gaming, widget };
}

const PAGE_CAPS = ["widgets", "text_image"];
/** A page that also shows web pages. */
const WEB_CAPS = [...PAGE_CAPS, "web_page"];
/** A page of a scene past its `hello`. The function returns what it got about widgets since the last call. */
async function pageOf(channel: Channel, scene: TestOverlay | "main", caps = PAGE_CAPS): Promise<() => Promise<Json[]>> {
  const { overlay: generation } = await channel.rpc.getLinkGenerations!() as { overlay: number };
  const token = scene === "main" ? await signLink(testEnv.LINK_KEY!, channel.id, "o", generation) : scene.token;
  const page = await openPage((request) => handleRequest(request, testEnv), token, { caps });
  sockets.add(page.socket);
  await vi.waitFor(() => expect(page.messages.some(({ t }) => t === "widgets")).toBe(true));
  return async () => {
    await page.settle();
    return (page.messages.splice(0) as Json[]).filter(({ t }) => t === "widgets" || t === "widget_data");
  };
}
/** The last list a page got. */
const lastItems = async (news: () => Promise<Json[]>): Promise<Json[]> =>
  (await news()).filter(({ t }) => t === "widgets").at(-1)!.items as Json[];

describe("ein Lauf in mehreren Szenen", () => {
  it("bleibt einer, bis er in keiner Szene mehr zu sehen ist; das nächste Einblenden zählt neu", async () => {
    const { channel, irl, widget } = await setup();
    const { start, at } = clock();
    expect(await showIn(channel, widget, "main")).toEqual({ ok: true });
    await write(channel, ANNA, "ja");
    const [run] = await live(channel);
    expect(await rows(channel)).toEqual([{ widget_id: widget.id, overlay: "main", run_at: start, shown_at: start }]);

    at(5_000);
    expect(await showIn(channel, widget, irl.key)).toEqual({ ok: true });
    expect(await live(channel)).toEqual([run]);
    expect(await rows(channel)).toEqual(expect.arrayContaining([
      { widget_id: widget.id, overlay: "main", run_at: start, shown_at: start },
      { widget_id: widget.id, overlay: irl.key, run_at: start, shown_at: start + 5_000 }]));
    // Not saved yet, so it would be gone if the round had been dropped.
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });

    at(6_000);
    expect(await hideIn(channel, widget, "main")).toEqual({ ok: true });
    expect(await live(channel)).toEqual([run]);
    expect(await shownIn(channel, widget)).toEqual([irl.key]);
    await write(channel, BEN, "ja");
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja"] });

    at(7_000);
    expect(await hideIn(channel, widget, irl.key)).toEqual({ ok: true });
    expect(await both(channel)).toEqual([[], []]);
    expect(await votes(channel)).toBeNull();

    at(8_000);
    await showIn(channel, widget, irl.key);
    await write(channel, BEN, "nein");
    expect(await live(channel)).toMatchObject([{ shown_at: start + 8_000 }]);
    expect(await votes(channel)).toEqual({ [BEN]: ["nein"] });
  });

  it("beginnt ohne Angabe überall, wo das Widget liegt, und endet ohne Angabe überall", async () => {
    const { channel, irl, widget } = await setup();
    const { start } = clock();
    await show(channel, widget);
    expect(await within(channel, (ctx) => placedOverlays(ctx, widget.id as number).sort())).toEqual(["main", irl.key].sort());
    expect((await rows(channel)).map(({ overlay }) => overlay as string).sort()).toEqual(["main", irl.key].sort());
    expect((await rows(channel)).every(({ run_at, shown_at }) => run_at === start && shown_at === start)).toBe(true);
    expect((await send(channel, "POST", `/widgets/${String(widget.id)}/hide`)).status).toBe(204);
    expect(await both(channel)).toEqual([[], []]);
  });

  it("ändert sich nicht, wenn das Widget dort schon zu sehen ist", async () => {
    const { channel, irl, widget } = await setup();
    const { at } = clock();
    await show(channel, widget);
    await write(channel, ANNA, "ja");
    const before = await both(channel);
    at(5_000);
    for (const overlay of [null, "main", irl.key]) expect(await showIn(channel, widget, overlay)).toEqual({ ok: true });
    expect(await both(channel)).toEqual(before);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
  });

  it("bekommt ohne Angabe nur die fehlenden Szenen dazu", async () => {
    const { channel, irl, widget } = await setup();
    const { start, at } = clock();
    await showIn(channel, widget, irl.key);
    const [run] = await live(channel);
    at(5_000);
    await show(channel, widget);
    expect(await live(channel)).toEqual([run]);
    expect(await rows(channel)).toEqual(expect.arrayContaining([
      { widget_id: widget.id, overlay: irl.key, run_at: start, shown_at: start },
      { widget_id: widget.id, overlay: "main", run_at: start, shown_at: start + 5_000 }]));
  });

  it("gilt überfällig als nicht zu sehen: Einblenden beginnt einen neuen, nur in der genannten Szene", async () => {
    const { channel, irl, widget } = await setup();
    const { start, at } = clock();
    await show(channel, widget);
    await write(channel, ANNA, "ja");
    await sql(channel, "UPDATE widget_live SET hide_at = ?", start + 1_000);
    at(1_000);
    expect(await shownIn(channel, widget)).toEqual([]);
    await showIn(channel, widget, irl.key);
    expect(await live(channel)).toMatchObject([{ shown_at: start + 1_000 }]);
    expect(await rows(channel)).toEqual([{ widget_id: widget.id, overlay: irl.key, run_at: start + 1_000, shown_at: start + 1_000 }]);
    await write(channel, BEN, "nein");
    expect(await votes(channel)).toEqual({ [BEN]: ["nein"] });
  });

  it("übersteht einen Neustart in jeder seiner Szenen", async () => {
    const { channel, irl, widget } = await setup();
    await showIn(channel, widget, irl.key);
    const before = await both(channel);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await both(channel)).toEqual(before);
    expect(await shownIn(channel, widget)).toEqual([irl.key]);
  });

  it("ändert sich ganz oder gar nicht", async () => {
    const { channel, irl, widget } = await setup();
    await showIn(channel, widget, "main");
    await write(channel, ANNA, "ja");
    const before = await both(channel);
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON widget_live_overlay BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    await expect(showIn(channel, widget, irl.key)).rejects.toThrow();
    expect(await both(channel)).toEqual(before);
    await sql(channel, "DELETE FROM widget_live");
    await sql(channel, "DELETE FROM widget_live_overlay");
    await within(channel, (ctx) => { expect(() => showWidget(ctx, widget.id as number, Date.now())).toThrow(); });
    expect(await both(channel)).toEqual([[], []]);
  });
});

describe("Fehler", () => {
  const refused = (error: string, status: number): Json => ({ ok: false, error, status });

  it("nennen beim Einblenden die unbekannte Szene und die, in der es nicht liegt", async () => {
    const { channel, gaming, widget } = await setup();
    await addPlace(channel, widget, "gibt-es-nicht");
    expect(await showIn(channel, widget, "gibt-es-nicht")).toEqual(refused("overlay_not_found", 404));
    expect(await showIn(channel, widget, gaming.key)).toEqual(refused("widget_not_placed", 409));
    expect(await showIn(channel, { id: 99 }, gaming.key)).toEqual(refused("widget_not_found", 404));
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    expect(await showIn(channel, widget, "main")).toEqual(refused("chat_unavailable", 409));
    expect(await both(channel)).toEqual([[], []]);
  });

  it("gibt es auch, wenn es nur in einer unbekannten Szene liegt", async () => {
    const { channel, irl, widget } = await setup();
    await sql(channel, "DELETE FROM widget_place WHERE overlay = 'main'");
    await removeOverlay(channel.id, irl.key);
    expect(await showIn(channel, widget)).toEqual(refused("widget_not_placed", 409));
  });

  it("gibt es beim Ausblenden nur für eine unbekannte Szene", async () => {
    const { channel, irl, gaming, widget } = await setup();
    await showIn(channel, widget, "main");
    const before = await both(channel);
    expect(await hideIn(channel, widget, "gibt-es-nicht")).toEqual(refused("overlay_not_found", 404));
    for (const { key } of [irl, gaming]) expect(await hideIn(channel, widget, key)).toEqual({ ok: true });
    expect(await hideIn(channel, { id: 99 }, "main")).toEqual(refused("widget_not_found", 404));
    expect(await both(channel)).toEqual(before);
  });
});

describe("das Ende in allen Szenen", () => {
  const ENDINGS: ReadonlyArray<[string, (channel: Channel, widget: Json) => Promise<unknown>]> = [
    ["Frist", async (channel) => {
      await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now() - 1);
      await channel.rpc.suppressAlarmsForTest!(false);
      await channel.rpc.nextWakeForTest!(Date.now());
      await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
      await channel.rpc.drainBackgroundWorkForTest!();
    }],
    ["Löschen des Widgets", (channel, widget) => remove(channel, "/widgets", widget)],
    ["Import", async (channel) => { expect((await importInto(channel, { ...await exportOf(channel), widgets: [] })).status).toBe(200); }]
  ];
  it.each(ENDINGS)("%s", async (_name, end) => {
    const { channel, irl, widget } = await setup();
    await show(channel, widget);
    const pages = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    for (const news of pages) expect(await news()).toMatchObject([{ items: [{ id: widget.id }] }]);
    await end(channel, widget);
    expect(await both(channel)).toEqual([[], []]);
    for (const news of pages) expect(await lastItems(news)).toEqual([]);
  });

  it("Sperren des Kanals", async () => {
    const { channel, widget } = await setup();
    await show(channel, widget);
    expect(await channel.rpc.setSuspended!(true, channel.id, testActor)).toMatchObject({ ok: true });
    expect(await both(channel)).toEqual([[], []]);
  });
});

describe("!hotwords", () => {
  it("blendet überall ein, wo es liegt, und überall aus, auch wenn es nur in einer Szene zu sehen ist", async () => {
    const { channel, irl, widget } = await setup();
    const { at } = clock();
    await write(channel, MOD, "!hotwords");
    expect(await shownIn(channel, widget)).toEqual(["main", irl.key].sort());
    at(4_000);
    await hideIn(channel, widget, "main");
    await write(channel, MOD, "!hotwords");
    expect(await both(channel)).toEqual([[], []]);
    at(8_000);
    await showIn(channel, widget, irl.key);
    at(9_000);
    await write(channel, MOD, "!hotwords stop");
    expect(await both(channel)).toEqual([[], []]);
  });

  it("geht auch, wenn es nur außerhalb der ersten Szene liegt", async () => {
    const { channel, irl, widget } = await setup();
    await sql(channel, "DELETE FROM widget_place WHERE overlay = 'main'");
    const news = await pageOf(channel, irl);
    await news();
    await write(channel, MOD, "!hotwords");
    expect(await shownIn(channel, widget)).toEqual([irl.key]);
    expect(await lastItems(news)).toMatchObject([{ id: widget.id, place: PLACE }]);
  });

  it("ist auch kurz nach dem Einblenden in einer weiteren Szene gesperrt", async () => {
    const { channel, irl, widget } = await setup();
    const { at } = clock();
    await showIn(channel, widget, "main");
    at(10_000);
    await showIn(channel, widget, irl.key);
    at(11_000);
    await write(channel, MOD, "!hotwords");
    expect(await shownIn(channel, widget)).toEqual(["main", irl.key].sort());
    at(13_000);
    await write(channel, MOD, "!hotwords");
    expect(await shownIn(channel, widget)).toEqual([]);
  });

  it("beginnt mit festen Antworten einen neuen Lauf; wo es zu sehen war, bleibt `shown_at`, die übrigen kommen dazu", async () => {
    const { channel, irl, widget } = await setup();
    const { start, at } = clock();
    await showIn(channel, widget, irl.key);
    await write(channel, ANNA, "vielleicht");
    at(4_000);
    await write(channel, MOD, "!hotwords ja nein");
    expect(await live(channel)).toMatchObject([{ widget_id: widget.id, shown_at: start + 4_000 }]);
    expect(await rows(channel)).toHaveLength(2);
    expect(await rows(channel)).toEqual(expect.arrayContaining([
      { widget_id: widget.id, overlay: irl.key, run_at: start + 4_000, shown_at: start },
      { widget_id: widget.id, overlay: "main", run_at: start + 4_000, shown_at: start + 4_000 }]));
    await write(channel, BEN, "ja");
    expect(await votes(channel)).toEqual({ [BEN]: ["ja"] });
  });

  it("ändert mit festen Antworten ganz oder gar nichts", async () => {
    const { channel, irl, widget } = await setup();
    const { at } = clock();
    await showIn(channel, widget, irl.key);
    await write(channel, ANNA, "vielleicht");
    const before = await both(channel);
    await sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON seen_id WHEN NEW.message_id LIKE 'w:%'
      BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
    at(4_000);
    await write(channel, MOD, "!hotwords ja nein");
    expect(await both(channel)).toEqual(before);
    expect(await votes(channel)).toEqual({ [ANNA]: ["vielleicht"] });
  });
});

describe("Platz weg", () => {
  it("blendet nur dort aus, wo es nicht mehr liegt, und beendet den Lauf mit der letzten Szene", async () => {
    const { channel, irl, widget } = await setup();
    await show(channel, widget);
    await write(channel, ANNA, "ja");
    const run = await live(channel);
    const gone = (): Promise<boolean> => within(channel, (ctx) => hideUnplacedWidgets(ctx, widget.id as number));
    expect(await gone()).toBe(false);
    await sql(channel, "DELETE FROM widget_place WHERE overlay = 'main'");
    expect(await gone()).toBe(true);
    expect(await live(channel)).toEqual(run);
    expect((await rows(channel)).map(({ overlay }) => overlay)).toEqual([irl.key]);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
    await sql(channel, "DELETE FROM widget_place");
    expect(await gone()).toBe(true);
    expect(await both(channel)).toEqual([[], []]);
  });

  it("gilt auch für eine gelöschte Szene, für alle Widgets zugleich; ihr ruhender Platz zählt nicht", async () => {
    const { channel, irl, widget } = await setup();
    const banner = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }));
    await addPlace(channel, banner, irl.key);
    await showIn(channel, widget, irl.key);
    await show(channel, banner);
    await removeOverlay(channel.id, irl.key);
    expect(await within(channel, (ctx) => hideUnplacedWidgets(ctx, null))).toBe(true);
    expect((await rows(channel)).map(({ widget_id, overlay }) => [widget_id, overlay])).toEqual([[banner.id, "main"]]);
    expect((await live(channel)).map(({ widget_id }) => widget_id)).toEqual([banner.id]);
    expect(await sql(channel, "SELECT * FROM widget_place WHERE overlay = ?", irl.key)).toHaveLength(2);
  });

  it.each([["der Lauf geht in der ersten Szene weiter", null], ["mit der letzten Szene endet der Lauf", "irl"]] as const)(
    "folgt auf das Zurückholen eines Stands ohne diesen Platz, und die Seite erfährt davon: %s", async (_name, only) => {
      const { channel, irl, widget } = await setup();
      // A state with a place in the first scene only, and then the change that is taken back.
      await sql(channel, "DELETE FROM widget_place WHERE overlay = ?", irl.key);
      await changeWidget(channel, widget, { name: "Runde" });
      const seq = await lastSeq(channel);
      await addPlace(channel, widget, irl.key);
      await showIn(channel, widget, only && irl.key);
      const run = await live(channel);
      const pages = [await pageOf(channel, "main"), await pageOf(channel, irl)];
      for (const news of pages) await news();
      const { plan_id } = await check(channel, [seq]);
      await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
      expect(await live(channel)).toEqual(only ? [] : run);
      expect((await rows(channel)).map(({ overlay }) => overlay)).toEqual(only ? [] : ["main"]);
      expect(await lastItems(pages[0]!)).toMatchObject(only ? [] : [{ id: widget.id, name: "Wörter" }]);
      expect(await lastItems(pages[1]!)).toEqual([]);
    });
});

describe("Nachrichten je Szene", () => {
  it("nennen Größe, Platz und Widgets der eigenen Szene und überall denselben Beginn", async () => {
    const { channel, irl, gaming, widget } = await setup();
    const { start, at } = clock();
    const [main, further, other] = [await pageOf(channel, "main"), await pageOf(channel, irl), await pageOf(channel, gaming)];
    for (const [news, scene] of [[main, MAIN_SIZE], [further, IRL_SIZE], [other, { w: 1280, h: 720 }]] as const) {
      expect(await news()).toEqual([{ t: "widgets", now: start, scene, items: [] }]);
    }
    await showIn(channel, widget, "main");
    expect(await lastItems(main)).toMatchObject([{ id: widget.id, place: DEFAULT_WIDGET_PLACE, shown_at: start }]);
    expect(await lastItems(further)).toEqual([]);

    at(2_000);
    await showIn(channel, widget, irl.key);
    expect(await lastItems(further)).toMatchObject([{ id: widget.id, place: PLACE, shown_at: start }]);
    expect(await lastItems(main)).toMatchObject([{ id: widget.id, place: DEFAULT_WIDGET_PLACE, shown_at: start }]);
    await hideIn(channel, widget, "main");
    expect(await lastItems(main)).toEqual([]);
    expect(await lastItems(further)).toMatchObject([{ id: widget.id }]);
    expect(await lastItems(other)).toEqual([]);

    // Also for a page that only comes now, and for every page of a scene.
    expect(await (await pageOf(channel, irl))()).toMatchObject([{ scene: IRL_SIZE, items: [{ id: widget.id, place: PLACE, shown_at: start }] }]);
    expect(await (await pageOf(channel, "main"))()).toMatchObject([{ scene: MAIN_SIZE, items: [] }]);
  });

  it("schicken neue Daten an jede Szene, die sie zeigt, auch bei gleichem Text, und nur einmal", async () => {
    const { channel, irl, gaming, widget } = await setup();
    await show(channel, widget);
    const pages = [await pageOf(channel, "main"), await pageOf(channel, irl), await pageOf(channel, irl)];
    const other = await pageOf(channel, gaming);
    for (const news of [...pages, other]) await news();
    await write(channel, ANNA, "ja");
    const sendChanged = (): Promise<void> => within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number, true); });
    await sendChanged();
    const data = { persons: 1, rows: [{ label: "ja", emote_id: null, n: 1 }] };
    for (const news of pages) expect(await news()).toEqual([{ t: "widget_data", id: widget.id, data }]);
    await sendChanged();
    for (const news of [...pages, other]) expect(await news()).toEqual([]);

    await hideIn(channel, widget, "main");
    for (const news of pages) await news();
    await write(channel, BEN, "ja");
    await sendChanged();
    expect(await pages[0]!()).toEqual([]);
    for (const news of pages.slice(1)) expect(await news()).toMatchObject([{ t: "widget_data", data: { persons: 2 } }]);
  });

  it("holen nach, was nur die Seite einer Szene noch nicht hat", async () => {
    const { channel, irl, widget } = await setup();
    await show(channel, widget);
    const [main, first] = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    await write(channel, ANNA, "ja");
    // The second page of the scene is up to date with its `hello`, the others are not.
    const second = await pageOf(channel, irl);
    for (const news of [main, first, second]) await news();
    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number, true); });
    for (const news of [main, first, second]) expect(await news()).toMatchObject([{ t: "widget_data", data: { persons: 1 } }]);
  });

  it("tragen in Bildadressen nur das Token der eigenen Szene, und keine ohne Token", async () => {
    const { channel, irl, gaming } = await setup();
    const logo = await channel.rpc.insertMediaForTest!("image", "logo") as number;
    const banner = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), media_id: logo }] } }));
    for (const scene of [irl, gaming]) await addPlace(channel, banner, scene.key);
    const mainToken = await channel.rpc.overlayMediaTokenForTest!() as string;
    const pages = [["main", mainToken], [irl, irl.token], [gaming, gaming.token]] as const;
    const opened = await Promise.all(pages.map(async ([scene, token]) => [await pageOf(channel, scene), token] as const));
    await show(channel, banner);
    for (const [news, token] of opened) {
      const received = await news();
      const url = (received.at(-1)!.items as Json[])[0]!.data.media[logo] as string;
      expect(new URL(url, "https://alertwerk.test").searchParams.get("t")).toBe(token);
      const others = pages.map(([, other]) => other).filter((other) => other !== token);
      for (const other of others) expect(JSON.stringify(received)).not.toContain(encodeURIComponent(other));
    }
    // As right after a new link: the token that is known does not belong to it.
    await within(channel, (ctx) => {
      ctx.sql.exec("UPDATE overlay SET link_id = 'neu' WHERE record_id = ?", irl.key);
      sendWidgets(ctx);
    });
    expect(await lastItems(opened[1]![0])).toMatchObject([{ id: banner.id, data: { media: {} } }]);
    expect((await lastItems(opened[2]![0]))[0]!.data.media[logo]).toContain(encodeURIComponent(gaming.token));
  });

  it("werden je Szene verglichen", async () => {
    const { channel, irl, widget } = await setup();
    const text = (): Promise<string | null> => within(channel, shownWidgets);
    expect(await text()).toBeNull();
    await showIn(channel, widget, irl.key);
    const onlyIrl = await text();
    expect(onlyIrl).not.toBeNull();
    // Where nothing is shown, the size does not matter.
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: 1 });
    expect(await text()).toBe(onlyIrl);
    await sql(channel, "UPDATE overlay SET w = 1000 WHERE record_id = ?", irl.key);
    const resized = await text();
    expect(resized).not.toBe(onlyIrl);
    await showIn(channel, widget, "main");
    expect(await text()).not.toBe(resized);
  });
});

describe("nach einem Rückfall", () => {
  /** The fallback state shows the widget and knows nothing of the rows per scene: they are missing, or of an older run. */
  async function runOfFallback(setupOf: Setup, stale: boolean): Promise<Json> {
    const { channel, irl, widget } = setupOf;
    const now = Date.now();
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (?, ?, ?, ?)",
      widget.id as number, now - 9_000, now + 60_000, now);
    if (stale) await sql(channel, "INSERT INTO widget_live_overlay (widget_id, overlay, run_at, shown_at) VALUES (?, ?, 5, 5)",
      widget.id as number, irl.key);
    return (await live(channel))[0]!;
  }

  it.each([["ohne Zeile", false], ["mit einer veralteten Zeile", true]])(
    "ist ein Lauf %s nur in der ersten Szene zu sehen und bleibt es, wenn eine zweite dazukommt", async (_name, stale) => {
      const made = await setup();
      const { channel, irl, widget } = made;
      const run = await runOfFallback(made, stale);
      expect(await shownIn(channel, widget)).toEqual(["main"]);
      const [main, further] = [await pageOf(channel, "main"), await pageOf(channel, irl)];
      expect(await lastItems(main)).toMatchObject([{ id: widget.id, shown_at: run.shown_at }]);
      expect(await lastItems(further)).toEqual([]);

      const { start } = clock();
      await showIn(channel, widget, irl.key);
      expect(await live(channel)).toEqual([run]);
      expect(await rows(channel)).toHaveLength(2);
      expect(await rows(channel)).toEqual(expect.arrayContaining([
        { widget_id: widget.id, overlay: "main", run_at: run.shown_at, shown_at: run.shown_at },
        { widget_id: widget.id, overlay: irl.key, run_at: run.shown_at, shown_at: start }]));
      for (const news of [main, further]) expect(await lastItems(news)).toMatchObject([{ id: widget.id, shown_at: run.shown_at }]);
    });

  it("beendet Ausblenden in der ersten Szene so einen Lauf, in einer anderen nicht", async () => {
    const made = await setup();
    const { channel, irl, widget } = made;
    const run = await runOfFallback(made, true);
    await hideIn(channel, widget, irl.key);
    expect(await live(channel)).toEqual([run]);
    expect(await shownIn(channel, widget)).toEqual(["main"]);
    await hideIn(channel, widget, "main");
    expect(await both(channel)).toEqual([[], []]);
  });

  it("behält so ein Lauf mit festen Antworten seinen Beginn in der ersten Szene", async () => {
    const made = await setup();
    const { channel, irl, widget } = made;
    const run = await runOfFallback(made, true);
    const { start } = clock();
    await write(channel, MOD, "!hotwords ja nein");
    expect(await rows(channel)).toHaveLength(2);
    expect(await rows(channel)).toEqual(expect.arrayContaining([
      { widget_id: widget.id, overlay: "main", run_at: start, shown_at: run.shown_at },
      { widget_id: widget.id, overlay: irl.key, run_at: start, shown_at: start }]));
  });
});

it("die Liste nennt einen Lauf, gleich in welcher Szene, und das Löschen nimmt ihn mit", async () => {
  const { channel, irl, widget } = await setup();
  await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
  await showIn(channel, widget, irl.key);
  const [listed] = await widgets(channel);
  expect(listed).toMatchObject({ id: widget.id, live: { notice: null } });
  expect((await send(channel, "DELETE", `/widgets/${String(widget.id)}`, identity(listed!))).status).toBe(204);
  expect(await both(channel)).toEqual([[], []]);
});

describe("über die API", () => {
  const path = (widget: Json, rest = ""): string => `/widgets/${String(widget.id)}${rest}`;
  const answer = async (channel: Channel, method: string, to: string, body?: unknown): Promise<[number, unknown]> => {
    const response = await send(channel, method, to, body);
    const text = await response.text();
    return [response.status, text ? JSON.parse(text) : null];
  };
  const listed = async (channel: Channel): Promise<Json> => (await widgets(channel))[0]!;
  const entryCount = async (channel: Channel): Promise<number> =>
    (await sql(channel, "SELECT COUNT(*) AS n FROM change_entry"))[0]!.n as number;
  const places = (channel: Channel): Promise<Json[]> =>
    sql(channel, "SELECT overlay, x, y, sw FROM widget_place ORDER BY overlay");

  it("nennt je Widget die Plätze in bekannten Szenen, der Reihe nach, und wo es zu sehen ist", async () => {
    const { channel, irl, gaming, widget } = await setup();
    await addPlace(channel, widget, "unbekannt");
    await placeWidget(channel, widget, gaming.key, { x: 9, y: 8, sw: 7 });
    const main = { overlay: "main", place: DEFAULT_WIDGET_PLACE };
    expect(await listed(channel)).toMatchObject({ place: DEFAULT_WIDGET_PLACE, live: null, shown_in: [],
      places: [main, { overlay: irl.key, place: PLACE }, { overlay: gaming.key, place: { x: 9, y: 8, sw: 7 } }] });
    await show(channel, widget);
    await hideIn(channel, widget, irl.key);
    expect((await listed(channel)).shown_in).toEqual(["main", gaming.key]);
  });

  it("legt, verschiebt und nimmt heraus, in der genannten Szene, je mit genau einem Eintrag", async () => {
    const { channel, irl, gaming, widget } = await setup();
    const before = await entryCount(channel);
    const added = await placeWidget(channel, widget, gaming.key, { x: 9, y: 8, sw: 7 });
    expect(added).toMatchObject({ revision: widget.revision + 1, place: DEFAULT_WIDGET_PLACE });
    expect(await entryCount(channel)).toBe(before + 1);
    const moved = await placeWidget(channel, added, irl.key, { x: 4, y: 5, sw: 6 });
    expect(await places(channel)).toEqual(expect.arrayContaining([
      { overlay: "main", ...DEFAULT_WIDGET_PLACE }, { overlay: irl.key, x: 4, y: 5, sw: 6 }, { overlay: gaming.key, x: 9, y: 8, sw: 7 }]));
    const removed = await placeWidget(channel, moved, irl.key, null);
    expect(removed.places.map(({ overlay }: Json) => overlay)).toEqual(["main", gaming.key]);
    expect(await entryCount(channel)).toBe(before + 3);
    // `place` then is where a new one would be.
    const gone = await placeWidget(channel, removed, "main", null);
    expect(gone).toMatchObject({ place: DEFAULT_WIDGET_PLACE, places: [{ overlay: gaming.key }] });
    expect(await places(channel)).toEqual([{ overlay: gaming.key, x: 9, y: 8, sw: 7 }]);
  });

  it("lehnt eine unbekannte Szene ab und ändert nichts", async () => {
    const { channel, widget } = await setup();
    const before = [await places(channel), await entryCount(channel)];
    for (const wanted of [{ placed: true }, { placed: false }, { x: { from: 1, to: 2 } }, { shown: true }, { shown: false }]) {
      expect(await putWidgetInScene(channel, widget, "unbekannt", wanted)).toEqual({ status: 404, body: { error: "overlay_not_found" } });
    }
    expect([await places(channel), await entryCount(channel)]).toEqual(before);
  });

  it("nimmt höchstens so viele Plätze an, wie ein Widget haben darf; ruhende zählen nicht", async () => {
    const { channel, irl, gaming, widget } = await setup();
    for (let index = 0; index < 25; index += 1) await addPlace(channel, widget, `weg-${String(index)}`);
    const scenes = [irl, gaming];
    while (scenes.length < WIDGET_PLACE_LIMIT) scenes.push(await addOverlay(channel.id, { name: `Szene ${String(scenes.length)}` }));
    for (const { key } of scenes.slice(1, WIDGET_PLACE_LIMIT - 1)) await addPlace(channel, widget, key);
    const last = scenes.at(-1)!;
    expect(await putWidgetInScene(channel, widget, last.key, { placed: true }))
      .toEqual({ status: 409, body: { error: "widget_place_limit", kind: "widget", id: widget.id } });
    // Moving one that is there needs no room.
    expect(await placeWidget(channel, widget, irl.key, { x: 4 })).toMatchObject({ id: widget.id });
  });

  it("blendet je Szene ein und aus, ohne Eintrag, und nennt eine Szene ohne Platz", async () => {
    const { channel, irl, gaming, widget } = await setup();
    const before = await entryCount(channel);
    const pages = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    for (const news of pages) await news();
    expect(await showIn(channel, widget, irl.key)).toEqual({ ok: true });
    expect((await listed(channel)).shown_in).toEqual([irl.key]);
    expect(await lastItems(pages[1]!)).toMatchObject([{ id: widget.id }]);
    expect(await putWidgetInScene(channel, widget, gaming.key, { shown: true }))
      .toEqual({ status: 409, body: { error: "widget_not_placed", kind: "widget", id: widget.id } });
    expect(await answer(channel, "POST", path(widget, "/show"))).toEqual([204, null]);
    expect((await listed(channel)).shown_in).toEqual(["main", irl.key]);
    expect(await hideIn(channel, widget, "main")).toEqual({ ok: true });
    expect(await listed(channel)).toMatchObject({ shown_in: [irl.key], live: { notice: null } });
    expect(await answer(channel, "POST", path(widget, "/hide"), {})).toEqual([204, null]);
    expect(await listed(channel)).toMatchObject({ shown_in: [], live: null });
    expect(await entryCount(channel)).toBe(before);
  });

  it("nimmt beim Ein- und Ausblenden auch gar keinen Körper, und darin keine Szene", async () => {
    const { channel, widget } = await setup();
    const bare = (to: string, body?: string): Promise<Response> => handleRequest(new Request(
      `https://alertwerk.test/api/c/${channel.id}${path(widget, to)}`, { method: "POST", ...(body === undefined ? {} : { body }),
        headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
    for (const body of [undefined, ""]) {
      expect((await bare("/show", body)).status).toBe(204);
      expect((await listed(channel)).live).not.toBeNull();
      expect((await bare("/hide", body)).status).toBe(204);
      expect((await listed(channel)).live).toBeNull();
    }
    for (const to of ["/show", "/hide"]) {
      for (const key of ["szene", "overlay"]) {
        expect(await answer(channel, "POST", path(widget, to), { [key]: "main" }))
          .toEqual([400, { error: "validation_failed", fields: [{ field: key, code: "unknown_key" }] }]);
      }
    }
    expect((await bare("/show", "[1]")).status).toBe(400);
    expect((await listed(channel)).live).toBeNull();
  });

  it("schaltet mit der passenden Kennung und lehnt eine Kennung in falscher Form ab", async () => {
    const { channel, irl, widget } = await setup();
    const meant = { expected_record_id: widget.record_id };
    expect(await answer(channel, "POST", path(widget, "/show"), meant)).toEqual([204, null]);
    expect((await listed(channel)).shown_in).toEqual(["main", irl.key]);
    for (const expected_record_id of [null, 5, "", "x".repeat(65)]) {
      for (const to of ["/show", "/hide"]) {
        expect(await answer(channel, "POST", path(widget, to), { expected_record_id }))
          .toEqual([400, { error: "validation_failed", fields: [{ field: "expected_record_id", code: "shape" }] }]);
      }
    }
    expect((await listed(channel)).shown_in).toEqual(["main", irl.key]);
    expect(await answer(channel, "POST", path(widget, "/hide"), meant)).toEqual([204, null]);
    expect((await listed(channel)).live).toBeNull();
  });

  it("blendet beim Herausnehmen dort aus; mit der letzten Szene endet der Lauf", async () => {
    const { channel, irl, widget } = await setup();
    await show(channel, widget);
    await write(channel, ANNA, "ja");
    const run = await live(channel);
    const pages = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    for (const news of pages) await news();
    const without = await placeWidget(channel, widget, "main", null);
    expect(without).toMatchObject({ shown_in: [irl.key], live: { notice: null } });
    expect(await lastItems(pages[0]!)).toEqual([]);
    expect(await live(channel)).toEqual(run);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
    const nowhere = await placeWidget(channel, without, irl.key, null);
    expect(nowhere).toMatchObject({ places: [], shown_in: [], live: null, place: DEFAULT_WIDGET_PLACE });
    expect(await lastItems(pages[1]!)).toEqual([]);
    expect(await both(channel)).toEqual([[], []]);
    expect(await answer(channel, "POST", path(widget, "/show"))).toEqual([409, { error: "widget_not_placed" }]);
  });

  it("nennt die Seite veraltet, sobald eine Szene, in der es zu sehen ist, die Art nicht kann", async () => {
    const { channel, irl } = await setup();
    const banner = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }));
    const placed = await placeWidget(channel, banner, irl.key, PLACE);
    const outdated = async (): Promise<unknown> => (await widgets(channel)).find(({ id }) => id === banner.id)!.overlay_outdated;
    await pageOf(channel, "main");
    const old = await openPage((request) => handleRequest(request, testEnv), irl.token, { caps: ["widgets"] });
    sockets.add(old.socket);
    await old.settle();
    expect(await outdated()).toBe(false);
    await showIn(channel, banner, "main");
    expect(await outdated()).toBe(false);
    await showIn(channel, banner, irl.key);
    expect(await outdated()).toBe(true);
    // Also only there, without a place in the first scene.
    await placeWidget(channel, placed, "main", null);
    expect(await outdated()).toBe(true);
    await hideIn(channel, banner, irl.key);
    expect(await outdated()).toBe(false);
  });
});

describe("eine fremde Seite", () => {
  const ADDRESS = "https://widget.example/eins";

  /** A web page in the first scene and in „IRL“, not shown yet. */
  async function webSetup(): Promise<Setup> {
    const channel = await addChannel();
    const widget = await widgetInFirstScene(channel.id,
      await call(channel, "POST", "/widgets", { kind: "web_page", name: "Seite", address: ADDRESS }));
    const irl = await addOverlay(channel.id, { name: "IRL", ...IRL_SIZE });
    const gaming = await addOverlay(channel.id, { name: "Gaming" });
    await addPlace(channel, widget, irl.key);
    return { channel, irl, gaming, widget };
  }
  const webPages = async (channel: Channel, irl: TestOverlay): Promise<[() => Promise<Json[]>, () => Promise<Json[]>]> => {
    const pages: [() => Promise<Json[]>, () => Promise<Json[]>] =
      [await pageOf(channel, "main", WEB_CAPS), await pageOf(channel, irl, WEB_CAPS)];
    for (const news of pages) await news();
    return pages;
  };
  const dataOf = async (news: () => Promise<Json[]>): Promise<Json[]> => (await lastItems(news)).map(({ data }) => data as Json);
  /** `since` in the first scene and in „IRL“, as new pages hear it. */
  async function sinces(channel: Channel, irl: TestOverlay): Promise<Array<number | undefined>> {
    const all = [];
    for (const scene of ["main", irl] as const) {
      const messages: Json[] = await within(channel, (ctx) => {
        const sent: Json[] = [];
        sendWidgets({ ...ctx, widgetSockets: () => [fakePage(scene === "main" ? "main" : scene.key)],
          send: (_socket, message) => { sent.push(message as Json); } });
        return sent;
      });
      all.push(((messages[0]!.items as Json[])[0]?.data as Json | undefined)?.since as number | undefined);
    }
    return all;
  }
  /** Only what `sendWidgets` asks a socket: what its page said, and of which scene it is. */
  const fakePage = (overlay: string): WebSocket => ({ deserializeAttachment: () =>
    ({ role: "overlay", caps: WEB_CAPS, ...(overlay === "main" ? {} : { overlay }) }) }) as unknown as WebSocket;

  it("bekommen nur die Seiten der Szene, in der es zu sehen ist", async () => {
    const { channel, irl, widget } = await webSetup();
    const [main, other] = await webPages(channel, irl);
    const { start, at } = clock();
    await showIn(channel, widget, "main");
    expect(await dataOf(main)).toEqual([{ address: ADDRESS, since: start }]);
    const elsewhere = await other();
    expect(elsewhere.every(({ items }) => (items as Json[]).length === 0)).toBe(true);
    expect(JSON.stringify(elsewhere)).not.toContain(ADDRESS);

    at(1_000);
    await showIn(channel, widget, irl.key);
    expect(await dataOf(other)).toEqual([{ address: ADDRESS, since: start + 1_000 }]);
    at(2_000);
    await hideIn(channel, widget, "main");
    expect(await dataOf(main)).toEqual([]);
    expect(await dataOf(other)).toEqual([{ address: ADDRESS, since: start + 1_000 }]);
  });

  it("nennt je Szene, seit wann es dort zu sehen ist; nur neues Einblenden ändert das", async () => {
    const { channel, irl, widget } = await webSetup();
    const { start, at } = clock();
    await showIn(channel, widget, "main");
    at(5_000);
    await showIn(channel, widget, irl.key);
    expect(await sinces(channel, irl)).toEqual([start, start + 5_000]);
    at(6_000);
    for (const overlay of [null, "main", irl.key]) await showIn(channel, widget, overlay);
    expect(await sinces(channel, irl)).toEqual([start, start + 5_000]);
    at(7_000);
    await hideIn(channel, widget, "main");
    await showIn(channel, widget, "main");
    expect(await sinces(channel, irl)).toEqual([start + 7_000, start + 5_000]);
    at(8_000);
    await placeWidget(channel, (await widgets(channel))[0]!, irl.key, PLACE_MOVED);
    expect(await sinces(channel, irl)).toEqual([start + 7_000, start + 5_000]);
    // Without a row, as the version this one falls back to leaves it, the run counts.
    await sql(channel, "DELETE FROM widget_live_overlay");
    expect(await sinces(channel, irl)).toEqual([start, undefined]);
  });

  it("zählt auch bei stehender Uhr weiter, sobald es neu eingeblendet wird", async () => {
    const { channel, irl, widget } = await webSetup();
    clock();
    await show(channel, widget);
    const [main, other] = await sinces(channel, irl);
    expect(main).toBeDefined();
    expect(other).toBe(main);

    await hideIn(channel, widget);
    await showIn(channel, widget);
    const [again, againOther] = await sinces(channel, irl);
    expect(again).toBeGreaterThan(main!);
    expect(againOther).toBe(again);

    await hideIn(channel, widget, "main");
    await showIn(channel, widget, "main");
    const [alone, running] = await sinces(channel, irl);
    expect(alone).toBeGreaterThan(again!);
    expect(running).toBe(againOther);
    // The run itself keeps the clock: the schedule of „Text und Bild“ goes by it.
    expect((await live(channel))[0]!.shown_at).toBeLessThanOrEqual(againOther as number);
  });

  it("schickt eine neue Adresse sofort, Name und Platz lassen den Rahmen stehen", async () => {
    const { channel, irl, widget } = await webSetup();
    const { start, at } = clock();
    await showIn(channel, widget, "main");
    const [main] = await webPages(channel, irl);
    at(1_000);
    const changed = await changeWidget(channel, widget, { address: "https://widget.example/zwei" });
    expect(await dataOf(main)).toEqual([{ address: "https://widget.example/zwei", since: start }]);
    await changeWidget(channel, changed, { name: "Neu" });
    expect(await dataOf(main)).toEqual([{ address: "https://widget.example/zwei", since: start }]);
    await placeWidget(channel, (await widgets(channel))[0]!, "main", PLACE_MOVED);
    expect(await dataOf(main)).toEqual([{ address: "https://widget.example/zwei", since: start }]);
  });
});
