import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { signLink } from "../../src/crypto";
import { handleRequest } from "../../src/index";
import { TEXT_IMAGE_ITEMS_MAX, TEXT_IMAGE_TEXT_MAX, defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { WEB_PAGE_ADDRESS_MAX } from "../../src/shared/web-page";
import { DEFAULT_WIDGET_PLACE, WIDGET_LIMIT, WIDGET_NAME_MAX } from "../../src/shared/widgets";
import { cleanupDeliveryTests } from "./delivery-fixtures";
import { widgetInFirstScene } from "./first-scene";
import { addOverlay, openPage, type OverlayPage, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, call, check, codes, documentWith, element, identity, lastSeq, manageChannels, send, snapshot, sockets, sql, testEnv,
  type Channel, type Json
} from "./restore-fixtures";
import {
  addPlace, changeWidget, exportOf, newWidget, placeWidget, SETTINGS, show, votesOf, widgets, withoutReconciliation, withoutWidgetTimer
} from "./widget-fixtures";

// Name, settings and address of widgets in `PUT /overlays/:key/content`.

manageChannels();
withoutReconciliation();
afterEach(cleanupDeliveryTests);

const SECRET = "geheimwort";
const HOST = "widget.example";
const ADDRESS = `https://${HOST}/${SECRET}/eins`;
const OTHER = `https://anders.example/${SECRET}/zwei`;
const banner = (...texts: string[]): Json =>
  ({ ...defaultTextImageSettings(), items: texts.map((text) => ({ ...defaultTextImageItem(), text })) }) as Json;

const put = async (channel: Channel, key: string, body: unknown): Promise<{ status: number; body: Json | null }> => {
  const response = await send(channel, "PUT", `/overlays/${key}/content`, body);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
};
const SAVED = { status: 204, body: null };
const meant = ({ id, record_id }: Json, more: Json): Json => ({ id, record_id, ...more });
/** New content for a widget as it was read. */
const content = (widget: Json, wanted: Json, more: Json = {}): Json => meant(widget, { content: { from: widget.content_print, ...wanted }, ...more });
const address = (widget: Json, to: unknown, more: Json = {}): Json => meant(widget, { address: { to, from_revision: widget.address_revision }, ...more });
const about = ({ id }: Json): Json => ({ kind: "widget", id });
const refused = (status: number, error: string, more: Json = {}): unknown => ({ status, body: { error, ...more } });
const invalid = (field: string, code: string, more: Json = {}): unknown => refused(400, "validation_failed", { fields: [{ field, code }], ...more });
const now = async (channel: Channel, { id }: Json): Promise<Json> => (await widgets(channel)).find((widget) => widget.id === id)!;
const addresses = async (channel: Channel): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT value FROM kv WHERE key = 'widget_addresses'"))[0]?.value as string | undefined ?? "{}") as Json;
/** Everything a save can change. */
const everything = async (channel: Channel): Promise<unknown> => {
  const tables = ["overlay", "overlay_alert", "widget", "widget_place", "widget_live", "widget_live_overlay"];
  return [await snapshot(channel), ...await Promise.all(tables.map((table) => sql(channel, `SELECT * FROM ${table}`)))];
};
const elementsAfter = async (channel: Channel, seq: number | null): Promise<Json[]> => (await sql(channel,
  "SELECT seq, element_kind AS kind, element_key AS key, summary FROM change_element WHERE seq > ? ORDER BY id", seq ?? 0))
  .map((row) => ({ ...row, summary: JSON.parse(row.summary as string) as Json }));

/** A page of a scene past its `hello`. The function returns what it got since the last call. */
async function pageOf(channel: Channel, scene: TestOverlay | "main"): Promise<() => Promise<Json[]>> {
  const { overlay: generation } = await channel.rpc.getLinkGenerations!() as { overlay: number };
  const token = scene === "main" ? await signLink(testEnv.LINK_KEY!, channel.id, "o", generation) : scene.token;
  const page: OverlayPage = await openPage((request) => handleRequest(request, testEnv), token, { caps: ["widgets", "text_image", "web_page"] });
  sockets.add(page.socket);
  const news = async (): Promise<Json[]> => {
    await page.settle();
    await channel.rpc.drainBackgroundWorkForTest!();
    await page.settle();
    return page.messages.splice(0) as Json[];
  };
  await news();
  return news;
}

interface Stage { channel: Channel; irl: TestOverlay; first: Json; second: Json; page: Json }

/** „Eins“ in the first scene and in „IRL“, „Zwei“ and a web page with an address in the first one. */
async function stage(): Promise<Stage> {
  const channel = await addChannel();
  await withoutWidgetTimer(channel);
  const irl = await addOverlay(channel.id, { name: "IRL" });
  const made: Json[] = [];
  for (const body of [{ kind: "text_image", name: "Eins", settings: banner("Hallo") }, { kind: "text_image", name: "Zwei", settings: banner("Hallo") },
    { kind: "web_page", name: "Seite", address: ADDRESS }]) {
    made.push(await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", body)));
  }
  await addPlace(channel, made[0]!, irl.key);
  const [first, second, page] = await widgets(channel);
  return { channel, irl, first: first!, second: second!, page: page! };
}

describe("content_print", () => {
  it("steht für Name und Einstellungen, nicht für Platz, Auge und Adresse", async () => {
    const { channel, first, second, page } = await stage();
    expect(first.content_print).toMatch(/^[0-9a-f]{40}$/u);
    expect(second.content_print).not.toBe(first.content_print);
    await placeWidget(channel, first, "main", { x: 40, y: 40, sw: 40 });
    await show(channel, first);
    const moved = await now(channel, first);
    expect(moved.content_print).toBe(first.content_print);
    const addressed = await changeWidget(channel, page, { address: OTHER });
    expect(addressed.content_print).toBe(page.content_print);
    const named = await changeWidget(channel, moved, { name: "Neu" });
    const changed = await changeWidget(channel, named, { settings: banner("Tschüs") });
    expect(new Set([first, named, changed].map((widget) => widget.content_print)).size).toBe(3);
    // Back to what it was, with the keys in another order.
    const back = await changeWidget(channel, changed, { name: "Eins", settings: Object.fromEntries(Object.entries(first.settings as Json).reverse()) });
    await sql(channel, "UPDATE widget SET settings = ? WHERE id = ?",
      JSON.stringify(Object.fromEntries(Object.entries({ ...back.settings as Json, v: 1 }).reverse())), first.id as number);
    expect((await now(channel, first)).content_print).toBe(first.content_print);
  });

  it("steht nicht im Verlauf und nicht im Export", async () => {
    const { channel, first } = await stage();
    await changeWidget(channel, first, { name: "Neu" });
    expect(JSON.stringify(await sql(channel, "SELECT * FROM change_element"))).not.toContain("content_print");
    expect(JSON.stringify(await sql(channel, "SELECT * FROM change_element"))).not.toContain(first.content_print);
    const file = JSON.stringify(await exportOf(channel));
    expect(file).toContain("Neu");
    expect(file).not.toContain("content_print");
    expect(file).not.toContain((await now(channel, first)).content_print);
  });
});

describe("speichern", () => {
  it("Inhalt, Adresse und Platz in einem Eintrag, die Revision steigt je Widget einmal", async () => {
    const { channel, first, second, page } = await stage();
    const seq = await lastSeq(channel);
    expect(await put(channel, "main", { widgets: [
      content(first, { name: " Neu ", settings: banner("Tschüs") }, { x: { from: DEFAULT_WIDGET_PLACE.x, to: 50 } }),
      content(second, { name: "Drei" }, { shown: true }),
      address(page, OTHER, { content: { from: page.content_print, settings: { w: 300, h: 200 } }, y: { from: DEFAULT_WIDGET_PLACE.y, to: 60 } })
    ] })).toEqual(SAVED);
    expect(await now(channel, first)).toMatchObject({ name: "Neu", settings: banner("Tschüs"), place: { x: 50 }, revision: first.revision + 1 });
    expect(await now(channel, second)).toMatchObject({ name: "Drei", settings: second.settings, shown_in: ["main"], revision: second.revision + 1 });
    expect(await now(channel, page)).toMatchObject({ settings: { w: 300, h: 200 }, place: { y: 60 }, revision: page.revision + 1,
      address_host: "anders.example", address_revision: page.revision + 1 });
    expect(await addresses(channel)).toEqual({ [page.record_id as string]: { address: OTHER, revision: page.revision + 1 } });
    const elements = await elementsAfter(channel, seq);
    expect(new Set(elements.map((item) => item.seq)).size).toBe(1);
    expect(elements.map(({ key, summary }) => [key, summary])).toEqual([
      [first.record_id, { fields: ["name", "places", "settings"], name: "Neu" }], [second.record_id, { fields: ["name"], name: "Drei" }],
      [page.record_id, { fields: ["address", "places", "settings"], address_host: "anders.example", address_host_before: HOST }]]);
  });

  it("eine erste Adresse nennt keine Revision", async () => {
    const { channel } = await stage();
    const empty = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "web_page", name: "Leer" }));
    expect(await put(channel, "main", { widgets: [address(empty, ADDRESS, { shown: true })] })).toEqual(SAVED);
    expect(await now(channel, empty)).toMatchObject({ address_host: HOST, address_revision: empty.revision + 1, shown_in: ["main"] });
  });

  it("nebenan nur verschoben, ein- oder ausgeblendet ist kein Konflikt, auch nicht für die Adresse", async () => {
    const { channel, first, page } = await stage();
    for (const widget of [first, page]) {
      await placeWidget(channel, widget, "main", { x: 40, y: 40, sw: 40 });
      await show(channel, widget);
    }
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" }), address(page, OTHER)] })).toEqual(SAVED);
    expect(await now(channel, first)).toMatchObject({ name: "Neu", place: { x: 40, y: 40, sw: 40 } });
    expect(await now(channel, page)).toMatchObject({ address_host: "anders.example" });
  });

  it("eine neue Adresse stört den Inhalt nicht und umgekehrt", async () => {
    const { channel, page } = await stage();
    await changeWidget(channel, page, { address: OTHER });
    expect(await put(channel, "main", { widgets: [content(page, { settings: { w: 300, h: 200 } })] })).toEqual(SAVED);
    const read = await now(channel, page);
    await changeWidget(channel, read, { name: "Neu" });
    expect(await put(channel, "main", { widgets: [address(read, ADDRESS)] })).toEqual(SAVED);
    expect(await now(channel, page)).toMatchObject({ name: "Neu", settings: { w: 300, h: 200 }, address_host: HOST });
  });

  it("dieselbe Anfrage noch einmal gelingt und tut nichts, auch wenn ein Bild inzwischen im Papierkorb liegt", async () => {
    const { channel, first, second, page } = await stage();
    const image = await channel.rpc.insertMediaForTest!("image", "Bild") as number;
    const settings = { ...banner("Bild"), items: [{ ...defaultTextImageItem(), media_id: image }] };
    // „Zwei“ takes the name that „Eins“ gives up.
    const body = { widgets: [content(first, { name: "Neu", settings }), content(second, { name: "Eins" }), address(page, OTHER)] };
    expect(await put(channel, "main", body)).toEqual(SAVED);
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = 1 WHERE id = ?", image);
    const news = await pageOf(channel, "main");
    const before = await everything(channel);
    expect(await put(channel, "main", body)).toEqual(SAVED);
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
  });

  it("geänderter Inhalt erreicht die Seiten aller Szenen, in denen das Widget liegt, mit je einer Nachricht", async () => {
    const { channel, irl, first, page } = await stage();
    await addPlace(channel, page, irl.key);
    for (const widget of [first, page]) await show(channel, widget);
    const pages = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    expect(await put(channel, irl.key, { widgets: [content(first, { settings: banner("Tschüs") }), address(page, OTHER)] })).toEqual(SAVED);
    for (const news of pages) {
      const told = await news();
      expect(told.map(({ t }) => t)).toEqual(["widgets"]);
      expect(told[0]!.items).toMatchObject([{ id: first.id, settings: { items: [{ text: "Tschüs" }] } }, { id: page.id, data: { address: OTHER } }]);
    }
  });

  it("ist das Widget nur in einer anderen Szene eingeblendet, erfährt diese es", async () => {
    const { channel, irl, first } = await stage();
    expect(await put(channel, irl.key, { widgets: [meant(first, { shown: true })] })).toEqual(SAVED);
    const news = await pageOf(channel, irl);
    expect(await put(channel, "main", { widgets: [content(first, { settings: banner("Tschüs") })] })).toEqual(SAVED);
    expect((await news())[0]).toMatchObject({ t: "widgets", items: [{ settings: { items: [{ text: "Tschüs" }] } }] });
  });

  it("nirgends eingeblendet: Die Seiten erfahren nichts", async () => {
    const { channel, first } = await stage();
    const news = await pageOf(channel, "main");
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" })] })).toEqual(SAVED);
    expect(await news()).toEqual([]);
  });

  it("Einblenden prüft den neuen Inhalt", async () => {
    const { channel, first, second } = await stage();
    const before = await everything(channel);
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" }), content(second, { settings: banner() }, { shown: true })] }))
      .toEqual(refused(409, "widget_empty", about(second)));
    expect(await everything(channel)).toEqual(before);
    const emptied = await changeWidget(channel, second, { settings: banner() });
    expect(await put(channel, "main", { widgets: [content(emptied, { settings: banner("Da") }, { shown: true })] })).toEqual(SAVED);
    expect((await now(channel, second)).shown_in).toEqual(["main"]);
  });

  it("verliert ein eingeblendetes seinen letzten Eintrag, bleibt es wie nach PUT /widgets/:id eingeblendet", async () => {
    const { channel, first, second } = await stage();
    for (const widget of [first, second]) await show(channel, widget);
    await changeWidget(channel, await now(channel, first), { settings: banner() });
    expect(await put(channel, "main", { widgets: [content(second, { settings: banner() }, { shown: true })] })).toEqual(SAVED);
    const [one, two] = [await now(channel, first), await now(channel, second)];
    expect([two.shown_in, two.live === null]).toEqual([["main"], one.live === null]);
  });

  it("eine laufende Runde von Hot Words läuft mit ihren Stimmen und neuen Einstellungen weiter", async () => {
    const { channel } = await stage();
    const words = await newWidget(channel);
    await show(channel, words);
    for (const [person, text] of [["eins", "ja"], ["zwei", "nein"]]) {
      await channel.rpc.ingest!("channel.chat.message", "1", `nachricht-${person}`, Date.now(), {
        broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
        chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${person}`,
        message_type: "text", message: { text, fragments: [{ type: "text", text }] }, badges: [], color: null, cheer: null,
        reply: null, channel_points_custom_reward_id: null, source_broadcaster_user_id: null });
    }
    // Nothing saves the counts by itself: a round that is dropped would lose them.
    const running = (): Promise<WidgetContext["runtime"]["round"]> => runInDurableObject(env.CHANNEL.getByName(channel.id),
      (instance: unknown) => structuredClone((instance as { widgetContext(): WidgetContext }).widgetContext().runtime.round));
    const before = await running();
    expect(votesOf(before!)).toEqual({ eins: ["ja"], zwei: ["nein"] });
    expect(await put(channel, "main", { widgets: [content(words, { settings: { ...SETTINGS, min_persons: 3 } })] })).toEqual(SAVED);
    expect(await running()).toEqual(before);
    expect((await now(channel, words)).settings).toMatchObject({ min_persons: 3 });
  });

  it("kommt es im selben Auftrag erst in die Szene, geht beides; sonst nicht", async () => {
    const { channel, irl, second, page } = await stage();
    const before = await everything(channel);
    for (const wanted of [content(second, { name: "Neu" }), address(page, OTHER)]) {
      expect(await put(channel, irl.key, { widgets: [wanted] })).toEqual(refused(409, "widget_not_placed", about(wanted)));
    }
    expect(await everything(channel)).toEqual(before);
    expect(await put(channel, irl.key, { widgets: [content(second, { name: "Neu" }, { placed: true, shown: true })] })).toEqual(SAVED);
    expect(await now(channel, second)).toMatchObject({ name: "Neu", shown_in: [irl.key], revision: second.revision + 1 });
  });
});

describe("Konflikt", () => {
  it("beim Inhalt: nichts geschrieben, nichts gesendet", async () => {
    const { channel, first, second } = await stage();
    for (const widget of [first, second]) await show(channel, widget);
    await changeWidget(channel, await now(channel, second), { name: "Nebenan" });
    const news = await pageOf(channel, "main");
    const before = await everything(channel);
    for (const wanted of [{ name: "Neu" }, { settings: banner("Neu") }, { name: "Nebenan", settings: banner("Neu") }]) {
      expect(await put(channel, "main", { size: { from: { w: 1_920, h: 1_080 }, to: { w: 500, h: 500 } },
        widgets: [content(first, { name: "Anders" }, { x: { from: DEFAULT_WIDGET_PLACE.x, to: 50 } }), content(second, wanted, { shown: false })] }))
        .toEqual(refused(409, "revision_conflict", { ...about(second), part: "content" }));
    }
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
    // What is there already is no conflict.
    expect(await put(channel, "main", { widgets: [content(second, { name: "Nebenan" })] })).toEqual(SAVED);
    expect(await everything(channel)).toEqual(before);
  });

  it("bei der Adresse: nichts geschrieben, nichts gesendet, auch bei gleichem Host", async () => {
    const { channel, first, page } = await stage();
    await show(channel, page);
    await changeWidget(channel, await now(channel, page), { address: `${ADDRESS}/nebenan` });
    const news = await pageOf(channel, "main");
    const before = await everything(channel);
    const conflict = refused(409, "revision_conflict", { ...about(page), part: "address" });
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" }), address(page, OTHER)] })).toEqual(conflict);
    expect(await put(channel, "main", { widgets: [meant(page, { address: { to: OTHER, from_revision: null } })] })).toEqual(conflict);
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
    expect(await put(channel, "main", { widgets: [address(page, `${ADDRESS}/nebenan`)] })).toEqual(SAVED);
    expect(await everything(channel)).toEqual(before);
  });

  it("eine gesperrte Adresse lässt sich gezielt ersetzen", async () => {
    const { channel, page } = await stage();
    await channel.rpc.setActionEnvironmentForTest!({ TOPFI_ALLOWED_ORIGINS: `https://${HOST}` });
    const blocked = await now(channel, page);
    expect(blocked).toMatchObject({ address_host: null, address_revision: page.address_revision });
    expect(await put(channel, "main", { widgets: [meant(page, { address: { to: OTHER, from_revision: null } })] }))
      .toEqual(refused(409, "revision_conflict", { ...about(page), part: "address" }));
    expect(await put(channel, "main", { widgets: [address(blocked, OTHER, { shown: true })] })).toEqual(SAVED);
    expect(await now(channel, page)).toMatchObject({ address_host: "anders.example", address_revision: page.revision + 1, shown_in: ["main"] });
  });
});

describe("abgelehnt", () => {
  it("was nicht passt, mit dem Feld und dem Widget", async () => {
    const { channel, first, second, page } = await stage();
    const image = await channel.rpc.insertMediaForTest!("image", "Bild") as number;
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = 1 WHERE id = ?", image);
    const withImage = { ...banner(), items: [{ ...defaultTextImageItem(), media_id: image }] };
    const before = await everything(channel);
    const cases: Array<[Json, Json, string, string]> = [
      [content(first, { name: " " }), first, "name", "text"], [content(first, { name: "x".repeat(WIDGET_NAME_MAX + 1) }), first, "name", "text"],
      [content(first, { name: "Zwei" }), first, "name", "duplicate"],
      [content(first, { settings: 5 }), first, "settings", "object_required"],
      [content(first, { settings: { ...banner("x"), rotate_s: 1 } }), first, "settings.rotate_s", "range"],
      [content(first, { settings: withImage }), first, "settings.items[0].media_id", "media_missing"],
      [content(page, { settings: { w: 800, h: 600, address: ADDRESS } }), page, "settings.address", "unknown"],
      [address(first, ADDRESS), first, "address", "unknown_key"],
      ...([[`http://${HOST}/${SECRET}`, "url"], [[SECRET], "url"], [`https://${SECRET}@${HOST}/`, "credentials"],
        [`https://alertwerk.test/${SECRET}`, "own_host"], [`https://topfi.example/${SECRET}`, "topfi_origin"],
        [`https://${HOST}/${SECRET.repeat(400)}`, "length"]] as const)
        .map(([to, code]): [Json, Json, string, string] => [address(page, to), page, "address", code])
    ];
    for (const [wanted, widget, field, code] of cases) {
      const other = widget === first ? second : first;
      expect(await put(channel, "main", { widgets: [content(other, { settings: banner("Neu") }), wanted] }), `${field} ${code}`)
        .toEqual(invalid(`widgets[1].${field}`, code, about(widget)));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("was keine Anfrage ist, und nichts davon wiederholt die Adresse", async () => {
    const { channel, first, page } = await stage();
    const print = page.content_print as string;
    const before = await everything(channel);
    const cases: Array<[Json, string, string]> = [
      [{ content: null }, "content", "shape"], [{ content: { name: "Neu" } }, "content", "shape"], [{ content: { from: 1, name: "Neu" } }, "content", "shape"],
      [{ content: { from: print, name: 5 } }, "content", "shape"], [{ content: { from: print, [ADDRESS]: 1 } }, "content", "shape"],
      [{ address: ADDRESS }, "address", "shape"], [{ address: { to: ADDRESS } }, "address", "shape"], [{ address: { from_revision: 1 } }, "address", "shape"],
      [{ address: { to: ADDRESS, from_revision: "1" } }, "address", "shape"], [{ address: { to: ADDRESS, from_revision: 1.5 } }, "address", "shape"],
      [{ address: { to: ADDRESS, from_revision: 1, [ADDRESS]: 1 } }, "address", "shape"],
      [{ placed: false, content: { from: print, name: "Neu" } }, "placed", "mutually_exclusive"],
      [{ placed: false, address: { to: OTHER, from_revision: page.address_revision } }, "placed", "mutually_exclusive"]
    ];
    for (const [wanted, field, code] of cases) {
      expect(await put(channel, "main", { widgets: [meant(first, { shown: true }), meant(page, wanted)] }), JSON.stringify(wanted))
        .toEqual(invalid(`widgets[1].${field}`, code));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("zwei wollen denselben Namen, oder einen, der einem anderen bleibt", async () => {
    const { channel, first, second, page } = await stage();
    const before = await everything(channel);
    const cases: Array<[Json[], number, Json]> = [
      [[content(first, { name: "Neu" }), content(second, { name: " Neu " })], 1, second],
      [[content(second, { name: "Neu" }), content(first, { name: "Neu" })], 1, first],
      [[content(first, { name: "Seite" }), content(second, { name: "Drei" })], 0, first],
      // „Zwei“ keeps its name, whether it comes before or after and whether it names it.
      [[content(first, { name: "Zwei" }), content(second, { name: "Zwei", settings: banner("Neu") })], 0, first],
      [[content(second, { settings: banner("Neu") }), content(first, { name: "Zwei" })], 1, first],
      // What is there already keeps its name, too.
      [[content(second, { name: "Zwei" }), content(first, { name: "Zwei" })], 1, first],
      [[content(page, { name: "Eins" }), content(first, { settings: banner("Neu") })], 0, page]
    ];
    for (const [wanted, index, widget] of cases) {
      expect(await put(channel, "main", { widgets: wanted }), JSON.stringify(wanted.map((item) => item.content.name)))
        .toEqual(invalid(`widgets[${String(index)}].name`, "duplicate", about(widget)));
    }
    expect(await everything(channel)).toEqual(before);
  });

  for (const [title, names] of [["tauschen ihre Namen", ["Zwei", "Eins"]], ["rücken nach", ["Zwei", "Drei"]]] as const) {
    for (const order of [[0, 1], [1, 0]]) {
      it(`zwei ${title}, in der Reihenfolge ${order.join(", ")}; im Verlauf steht nur der Endstand, und er lässt sich zurückholen`, async () => {
        const { channel, first, second } = await stage();
        const seq = await lastSeq(channel);
        const wanted = [content(first, { name: names[0] }), content(second, { name: names[1] })];
        const body = { widgets: order.map((index) => wanted[index]) };
        expect(await put(channel, "main", body)).toEqual(SAVED);
        for (const [index, widget] of [first, second].entries()) {
          expect(await now(channel, widget)).toMatchObject({ name: names[index], revision: widget.revision + 1 });
        }
        expect((await elementsAfter(channel, seq)).map(({ key, summary }) => [key, summary])).toEqual(order.map((index) =>
          [[first, second][index]!.record_id, { fields: ["name"], name: names[index] }]));
        const saved = await everything(channel);
        expect(await put(channel, "main", body)).toEqual(SAVED);
        expect(await everything(channel)).toEqual(saved);

        const entry = await lastSeq(channel);
        const plan = await check(channel, [entry]);
        expect([plan.applicable, plan.elements.map(codes)]).toEqual([true, [[], []]]);
        await call(channel, "POST", "/changes/restore", { seqs: [entry], plan_id: plan.plan_id });
        expect([(await now(channel, first)).name, (await now(channel, second)).name]).toEqual(["Eins", "Zwei"]);
      });
    }
  }

  it("Einstellungen, die tiefer verschachtelt sind, als sich schreiben lässt, sind zu groß", async () => {
    const { channel, first, page } = await stage();
    const before = await everything(channel);
    const depth = 100_000;
    // With a key that is a number, V8 writes it recursively and runs out of stack.
    const deep = `{"0":1,"d":${"[".repeat(depth)}${"]".repeat(depth)}}`;
    for (const [widget, part] of [[first, `"content":{"from":"${String(first.content_print)}","settings":${deep}}`],
      [page, `"address":{"to":${deep},"from_revision":null}`]] as const) {
      const body = `{"widgets":[{"id":${String(widget.id)},"record_id":"${String(widget.record_id)}",${part}}]}`;
      const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/overlays/main/content`, { method: "PUT",
        headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" }, body }), testEnv);
      expect({ status: response.status, body: await response.json() }).toEqual(invalid("widgets[0]", "too_large", about(widget)));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("eine Art, die diese Fassung nicht kennt: der Name geht, Einstellungen nicht", async () => {
    const { channel, first } = await stage();
    await sql(channel, "UPDATE widget SET kind = 'später' WHERE id = ?", first.id as number);
    expect(await put(channel, "main", { widgets: [content(first, { settings: banner("x") })] })).toEqual(refused(400, "widget_kind_unknown", about(first)));
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" })] })).toEqual(SAVED);
    expect(await now(channel, first)).toMatchObject({ kind: "später", name: "Neu", settings: first.settings });
  });

  it("lässt sich der Eintrag nicht schreiben, bleibt alles, und keine Seite erfährt etwas", async () => {
    const { channel, first, page } = await stage();
    await show(channel, page);
    const news = await pageOf(channel, "main");
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    const before = await everything(channel);
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu" }), address(page, OTHER)] })).toEqual(refused(500, "change_log_failed"));
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
  });
});

describe("die Adresse im Verlauf", () => {
  it("steht in keiner Spalte, keiner Antwort und keinem Log", async () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    const { channel, first, page } = await stage();
    const answers: unknown[] = [];
    const ask = async (...wanted: Json[]): Promise<void> => { answers.push(await put(channel, "main", { widgets: wanted })); };
    await ask(address(page, OTHER, { shown: true }));
    await ask(address(page, `${ADDRESS}/drei`));
    await ask(address(page, `http://${HOST}/${SECRET}`));
    await ask(address(first, ADDRESS));
    await ask(address(page, `${ADDRESS}/${"x".repeat(17_000)}`));
    await ask(address(await now(channel, page), ADDRESS), content(first, { settings: banner() }, { shown: true }));
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    await ask(address(await now(channel, page), ADDRESS));
    await sql(channel, "DROP TRIGGER abbruch");
    expect(answers.map((answer) => (answer as { status: number }).status)).toEqual([204, 409, 400, 400, 400, 409, 500]);
    answers.push(await widgets(channel), await call(channel, "GET", "/changes"), await call(channel, "GET", `/changes/${String(await lastSeq(channel))}`));
    expect(JSON.stringify(answers)).not.toContain(SECRET);
    for (const table of ["change_entry", "change_element", "widget", "widget_live"]) {
      expect(JSON.stringify(await sql(channel, `SELECT * FROM ${table}`)), table).not.toContain(SECRET);
    }
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls.map((values) => values.map(String))))).not.toContain(SECRET);
    // The other way round: that is where it is.
    expect(await sql(channel, "SELECT key FROM kv WHERE value LIKE ?", `%${SECRET}%`)).toEqual([{ key: "widget_addresses" }]);
  });

  it("Zurückholen bringt Name und Einstellungen zurück und lässt die Adresse stehen", async () => {
    const { channel, first, page } = await stage();
    expect(await put(channel, "main", { widgets: [content(first, { name: "Neu", settings: banner("Tschüs") }),
      address(page, OTHER, { content: { from: page.content_print, name: "Andere", settings: { w: 300, h: 200 } } })] })).toEqual(SAVED);
    const seq = await lastSeq(channel);
    const plan = await check(channel, [seq]);
    expect(plan.applicable).toBe(true);
    expect(codes(element(plan, page.record_id as string))).toEqual(["address_kept"]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    expect(await now(channel, first)).toMatchObject({ name: first.name, settings: first.settings, content_print: first.content_print });
    expect(await now(channel, page)).toMatchObject({ name: page.name, settings: page.settings, address_host: "anders.example" });
    expect((await addresses(channel))[page.record_id as string]).toEqual({ address: OTHER, revision: page.revision + 1 });
  });
});

describe("Größe der Anfrage", () => {
  const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  /** Three bytes each. */
  const long = (count: number): string => "€".repeat(count);
  /** The number with the longest text there is, as `from` of a place. */
  const FAR = -0.000_001_234_567_890_123_456_7;
  const place = { x: { from: FAR, to: -200 / 7 }, y: { from: FAR, to: 200 / 3 }, sw: { from: FAR, to: 200 / 7 } };

  /** A full channel, and every widget of it with everything at its limit. */
  async function full(): Promise<{ channel: Channel; irl: TestOverlay; body: { alerts: Json[]; widgets: Json[] } }> {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id, { name: "IRL" });
    await call(channel, "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
    for (let index = 0; index < 10; index += 1) await call(channel, "POST", "/widgets", { kind: "text_image", name: `Banner ${String(index)}` });
    for (let index = 0; index < 9; index += 1) await call(channel, "POST", "/widgets", { kind: "web_page", name: `Seite ${String(index)}`, address: ADDRESS });
    const doc = JSON.stringify(documentWith(null));
    for (let index = ((await call(channel, "GET", "/alerts")).alerts as Json[]).length; index < 100; index += 1) {
      await sql(channel, "INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, 1, ?)", `Alert ${String(index)}`, doc, crypto.randomUUID());
    }
    const settings: Record<string, Json> = {
      hot_words: { ...SETTINGS, extra_fillers: Array.from({ length: 100 }, (_, index) => `${"ก".repeat(22)}${String(100 + index)}`),
        ignored_logins: Array.from({ length: 50 }, (_, index) => `${"a".repeat(23)}${String(10 + index)}`) },
      text_image: { ...banner(...Array.from({ length: TEXT_IMAGE_ITEMS_MAX }, () => long(TEXT_IMAGE_TEXT_MAX))), rotate_s: 600, schedule: { every_min: 240, for_s: 3600 } },
      web_page: { w: 1920, h: 1920 }
    };
    const start = `https://${HOST}/`;
    const all = await widgets(channel);
    expect(all).toHaveLength(WIDGET_LIMIT);
    return { channel, irl, body: {
      alerts: ((await call(channel, "GET", "/alerts")).alerts as Json[]).map((row) => meant(row, { placed: true, on: false, ...place })),
      widgets: all.map((widget, index) => content(widget, { name: `${long(WIDGET_NAME_MAX - 2)}${String(10 + index)}`, settings: settings[widget.kind as string] },
        { placed: true, shown: false, ...place,
          ...(widget.kind === "web_page" ? { address: { to: `${start}${"x".repeat(WEB_PAGE_ADDRESS_MAX - start.length)}`, from_revision: widget.address_revision } } : {}) }))
    } };
  }

  it("der größte gültige Entwurf passt, und ein Widget über seiner Grenze ist ein Fehler an diesem Widget", async () => {
    const { channel, irl, body } = await full();
    expect(body.alerts).toHaveLength(100);
    expect(bytes(body)).toBeGreaterThan(100 * 1024);
    const over = structuredClone(body);
    const last = over.widgets.at(-1)!;
    last.content = { ...last.content, settings: { ...last.content.settings, more: long(6_000) } };
    const before = await everything(channel);
    expect(await put(channel, irl.key, over)).toEqual(invalid("widgets[19]", "too_large", about(last)));
    expect(await everything(channel)).toEqual(before);

    expect(await put(channel, irl.key, body)).toEqual(SAVED);
    const [words, line] = await widgets(channel);
    expect(words!.settings.extra_fillers).toHaveLength(100);
    expect(line!.settings.items).toHaveLength(TEXT_IMAGE_ITEMS_MAX);
    expect((await widgets(channel)).every((widget) => (widget.places as Json[]).length === 1)).toBe(true);
    expect((await sql(channel, "SELECT COUNT(*) AS n FROM overlay_alert WHERE overlay = ?", irl.key))[0]!.n).toBe(100);
  });

  it("auch wenn jedes Widget seine Grenze ganz ausfüllt, scheitert es am Widget und nicht an der Anfrage", async () => {
    const { channel, irl, body } = await full();
    const limit = 16 * 1024;
    const filled = body.widgets.map((widget): Json => {
      const named = { from: widget.content.from as string, settings: { more: "" } };
      const room = limit - bytes({ content: named });
      return { ...widget, address: undefined, content: { ...named, settings: { more: "x".repeat(room) } } };
    });
    expect(bytes({ content: filled[0]!.content })).toBe(limit);
    const topfi = { x: { from: FAR, to: 1 }, y: { from: FAR, to: 1 }, sw: { from: FAR, to: 20 } };
    const size = { from: { w: FAR, h: FAR }, to: { w: 4_096, h: 4_096 } };
    // At its limit: read and refused for its content.
    const alerts = body.alerts;
    expect((await put(channel, irl.key, { alerts, widgets: filled, topfi, size })).status).toBe(409);
    expect(await put(channel, irl.key, { alerts, widgets: filled, topfi })).toMatchObject({ status: 400,
      body: { kind: "widget", id: filled[0]!.id, fields: expect.arrayContaining([{ field: "widgets[0].settings.more", code: "unknown" }]) } });
    // One byte more, and it is the size of this widget.
    filled[0]!.content.settings.more += "x";
    expect(await put(channel, irl.key, { widgets: filled })).toEqual(invalid("widgets[0]", "too_large", about(filled[0]!)));
  });

  it("größer als alles, was gültig sein kann, wird nicht gelesen", async () => {
    const { channel, irl } = await stage();
    expect(await put(channel, irl.key, { widgets: "x".repeat(400_000) })).toEqual(refused(413, "body_too_large"));
  });

  it("PUT /widgets/:id behält seine Grenze", async () => {
    const { channel, first } = await stage();
    const response = await send(channel, "PUT", `/widgets/${String(first.id)}`, { settings: { more: long(6_000) }, ...identity(first) });
    expect([response.status, await response.json()]).toEqual([413, { error: "body_too_large" }]);
  });
});
