import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { signLink } from "../../src/crypto";
import { handleRequest } from "../../src/index";
import type { SceneContent } from "../../src/shared/overlays";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE, WIDGET_PLACE_LIMIT } from "../../src/shared/widgets";
import { topfiFrameSource, topfiScenePlacement } from "../../src/stage";
import { cleanupDeliveryTests, setup as deliverySetup } from "./delivery-fixtures";
import { alertInFirstScene, widgetInFirstScene } from "./first-scene";
import { addOverlay, openPage, placeAlert, removeOverlay, type OverlayPage, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, addManager, call, directory, documentWith, identity, lastSeq, manageChannels, person, send, snapshot, sockets, sql, testEnv,
  type Channel, type Json, type Person
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { addPlace, alarmAt, newWidget, planAlarms, SETTINGS, votesOf, withoutReconciliation, withoutWidgetTimer } from "./widget-fixtures";

// `PUT /overlays/:key/content`: everything somebody changed in a scene, saved at once or not at all.

manageChannels();
withoutReconciliation();
afterEach(cleanupDeliveryTests);

const FRAME = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };
const MAIN_SIZE = { w: 1_920, h: 1_080 };
const SQUARE = { w: 1_080, h: 1_080 };
/** Where `addPlace` puts a widget. */
const PLACED = { x: 1, y: 2, sw: 3 };
const EMBED = { x: 1_245, foot: 818, size: 510, subtitles: true };
const OVERLAY_URL = "https://topfi.example/widget#key=widget-secret";
const [ANNA, BEN] = [uniqueTwitchId(), uniqueTwitchId()];

type Field = "x" | "y" | "sw";
const change = (from: number, to: number): Json => ({ from, to });
/** Every field of `to`, from where it is in `from`. */
const move = (from: Json, to: Json): Json =>
  Object.fromEntries(Object.entries(to).map(([field, value]) => [field, change(from[field] as number, value as number)]));
const meant = ({ id, record_id }: Json, more: Json = {}): Json => ({ id, record_id, ...more });

const put = async (channel: Channel, key: string, body: unknown, by: Person = channel): Promise<{ status: number; body: Json | null }> => {
  const response = await send(channel, "PUT", `/overlays/${key}/content`, body, by);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
};
const save = async (channel: Channel, key: string, body: Json): Promise<void> => {
  expect(await put(channel, key, body)).toEqual({ status: 204, body: null });
};
const refused = (status: number, error: string, more: Json = {}): unknown => ({ status, body: { error, ...more } });
const invalid = (field: string, code: string, more: Json = {}): unknown =>
  refused(400, "validation_failed", { fields: [{ field, code }], ...more });

const alertOf = (channel: Channel, { id }: Json): Promise<Json> => call(channel, "GET", `/alerts/${String(id)}`);
const widgetOf = async (channel: Channel, { id }: Json): Promise<Json> =>
  ((await call(channel, "GET", "/widgets")).widgets as Json[]).find((widget) => widget.id === id)!;
const placeIn = (row: Json, overlay: string): Json | undefined => (row.places as Json[]).find((place) => place.overlay === overlay);
const configOf = (channel: Channel): Promise<Json> => call(channel, "GET", "/config");
const topfiOf = (channel: Channel): Promise<Json> => call(channel, "GET", "/topfi");
const sizeOf = async (channel: Channel, key: string): Promise<Json> => {
  const { w, h } = ((await call(channel, "GET", "/overlays")).overlays as Json[]).find((overlay) => overlay.key === key)!;
  return { w, h };
};
const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT widget_id, shown_at FROM widget_live ORDER BY widget_id");
/** The elements of the entries after `seq`. */
const entriesAfter = (channel: Channel, seq: number | null): Promise<Json[]> => sql(channel,
  `SELECT entry.seq, entry.action, element.element_kind AS kind, element.element_key AS key FROM change_entry AS entry
   JOIN change_element AS element ON element.seq = entry.seq WHERE entry.seq > ? ORDER BY element.id`, seq ?? 0);
/** Everything a save can change. */
const everything = async (channel: Channel): Promise<unknown> => {
  const tables = ["overlay", "overlay_alert", "widget", "widget_place", "widget_live", "widget_live_overlay"];
  return [await snapshot(channel), ...await Promise.all(tables.map((table) => sql(channel, `SELECT * FROM ${table}`)))];
};
const votes = (channel: Channel): Promise<unknown> => runInDurableObject(env.CHANNEL.getByName(channel.id), (object: unknown) => {
  const { runtime } = (object as { widgetContext(): WidgetContext }).widgetContext();
  return runtime.round && votesOf(runtime.round);
});

let sequence = 0;
function write(channel: Channel, from: string, text: string): Promise<unknown> {
  sequence += 1;
  return channel.rpc.ingest!("channel.chat.message", "1", `inhalt-${String(sequence)}`, Date.now(), {
    broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
    chatter_user_id: from, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${String(sequence)}`,
    message_type: "text", message: { text, fragments: [{ type: "text", text }] }, badges: [], color: null, cheer: null, reply: null,
    channel_points_custom_reward_id: null, source_broadcaster_user_id: null });
}

const framed = async (channel: Channel, name: string, frame: Json | null = FRAME): Promise<Json> => alertInFirstScene(channel.id,
  await call(channel, "POST", "/alerts", { name, doc: { ...documentWith(null), ...(frame ? { frame } : {}) }, expected_revision: 0 }));
const banner = async (channel: Channel, name: string): Promise<Json> => widgetInFirstScene(channel.id,
  await call(channel, "POST", "/widgets", { kind: "text_image", name,
    settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }));

interface Stage { channel: Channel; irl: TestOverlay; one: Json; two: Json; words: Json; first: Json; second: Json }

/** Two alerts with a frame; „Wörter“ and „Eins“ in the first scene and in „IRL“, „Zwei“ only in the first one. */
async function stage(): Promise<Stage> {
  const channel = await addChannel();
  await withoutWidgetTimer(channel);
  const irl = await addOverlay(channel.id, { name: "IRL" });
  const [one, two] = [await framed(channel, "Ankunft"), await framed(channel, "Abschied")];
  const made = await newWidget(channel);
  const words = await call(channel, "PUT", `/widgets/${String(made.id)}`, { settings: { ...SETTINGS, min_persons: 1 }, ...identity(made) });
  const [first, second] = [await banner(channel, "Eins"), await banner(channel, "Zwei")];
  for (const widget of [words, first]) await addPlace(channel, widget, irl.key);
  return { channel, irl, one, two, words, first, second };
}

/** Puts Topfi, switched on, into a scene. */
async function withTopfi(channel: Channel, overlay: string): Promise<void> {
  await call(channel, "PUT", "/topfi/secrets", { overlay_url: OVERLAY_URL, api_url: "https://topfi.example", api_key: "api-secret" });
  await call(channel, "PUT", "/topfi", { enabled: true, embed: EMBED });
  if (overlay !== "main") await call(channel, "PUT", "/topfi/overlay", { overlay });
}
const topfiPlace = (embed = EMBED): Json => {
  const { x, y, sw } = topfiScenePlacement(embed, MAIN_SIZE);
  return { x, y, sw };
};

/** A page of a scene past its `hello`. The function returns what it got since the last call. */
async function pageOf(channel: Channel, scene: TestOverlay | "main"): Promise<() => Promise<Json[]>> {
  const { overlay: generation } = await channel.rpc.getLinkGenerations!() as { overlay: number };
  const token = scene === "main" ? await signLink(testEnv.LINK_KEY!, channel.id, "o", generation) : scene.token;
  const page: OverlayPage = await openPage((request) => handleRequest(request, testEnv), token, { caps: ["widgets", "text_image"] });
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
const kinds = (messages: Json[]): unknown[] => messages.map(({ t }) => t);
const shown = (message: Json): unknown[] => (message.items as Json[]).map(({ id, place }) => [id, place]);
const srcFor = (embed: typeof EMBED, scene: { w: number; h: number }): string => topfiFrameSource({ overlayUrl: OVERLAY_URL, embed, scene });

describe("alles in einem", () => {
  it.each(["main", "irl"] as const)("ein Eintrag und je Seite eine Nachricht mit dem Endstand (%s)", async (where) => {
    const test = await stage();
    const { channel, irl, one, two, words, first, second } = test;
    const key = where === "main" ? "main" : irl.key;
    await withTopfi(channel, key);
    if (where === "main") await sql(channel, "DELETE FROM widget_place WHERE widget_id = ? AND overlay = 'main'", first.id as number);
    else await sql(channel, "DELETE FROM widget_place WHERE widget_id = ? AND overlay = ?", first.id as number, irl.key);
    const other = where === "main" ? second : await banner(channel, "Drei");
    if (where === "irl") await addPlace(channel, other, irl.key);
    await save(channel, key, { widgets: [meant(other, { shown: true })] });
    const [size, wordsAt] = where === "main" ? [MAIN_SIZE, DEFAULT_WIDGET_PLACE] : [{ w: irl.w, h: irl.h }, PLACED];
    const [mainPage, irlPage] = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    const seq = await lastSeq(channel);

    await save(channel, key, {
      size: { from: size, to: SQUARE },
      alerts: [meant(one, { placed: true, ...move(FRAME, { x: 30 }) }), meant(two, { placed: true, on: where === "irl" })],
      widgets: [meant(words, { shown: true, ...move(wordsAt, { y: 50 }) }),
        meant(first, { placed: true, shown: true, ...move(DEFAULT_WIDGET_PLACE, { sw: 60 }) }), meant(other, { placed: false })],
      topfi: move(topfiPlace(), { x: 10 })
    });

    const entries = await entriesAfter(channel, seq);
    expect(new Set(entries.map((entry) => entry.seq)).size).toBe(1);
    expect(entries.map((entry) => [entry.action, entry.kind, entry.key])).toEqual([
      where === "main" ? ["update", "settings", "scene"] : ["update", "overlay", irl.key],
      ["update", "alert", one.record_id], ["update", "alert", two.record_id], ["update", "widget", words.record_id],
      ["update", "widget", first.record_id], ["update", "widget", other.record_id], ["update", "settings", "topfi"]]);
    expect(await sizeOf(channel, key)).toEqual(SQUARE);
    expect(placeIn(await alertOf(channel, one), key)!.place).toEqual({ x: 30, y: 20, sw: 40 });
    expect(placeIn(await alertOf(channel, two), key)!.on).toBe(where === "irl");
    expect(placeIn(await widgetOf(channel, other), key)).toBeUndefined();

    const embed = { ...EMBED, x: 192 };
    expect((await topfiOf(channel)).embed).toEqual(embed);
    const [mine, others] = where === "main" ? [await mainPage(), await irlPage()] : [await irlPage(), await mainPage()];
    expect(kinds(mine)).toEqual(["widgets", "topfi_config"]);
    expect(mine[0]!.scene).toEqual(SQUARE);
    expect(shown(mine[0]!)).toEqual([[words.id, { ...wordsAt, y: 50 }], [first.id, { ...DEFAULT_WIDGET_PLACE, sw: 60 }]]);
    expect(mine[1]).toMatchObject({ src: srcFor(embed, SQUARE), scene: SQUARE });
    expect(kinds(others).filter((kind) => kind === "widgets")).toHaveLength(1);
  });

  it("auch wenn das Objekt gerade erst aufgewacht ist, kommt Topfi ohne Umweg", async () => {
    const { channel } = await stage();
    await withTopfi(channel, "main");
    const news = await pageOf(channel, "main");
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    await channel.rpc.suppressAlarmsForTest!(true);
    await save(channel, "main", { size: { from: MAIN_SIZE, to: SQUARE } });
    const messages = await news();
    expect(messages[0]).toMatchObject({ t: "widgets", scene: SQUARE });
    expect(messages.filter(({ t }) => t === "topfi_config")).toEqual([expect.objectContaining({ src: srcFor(EMBED, SQUARE), scene: SQUARE })]);
  });
});

describe("Topfis Geheimnis", () => {
  const defer = (channel: Channel): Promise<unknown> => channel.rpc.deferTopfiConfigurationSecretReadForTest!();
  const waits = async (channel: Channel): Promise<void> => {
    await expect.poll(() => channel.rpc.topfiConfigurationSecretReadWaitingForTest!()).toBe(true);
  };
  const resume = (channel: Channel): Promise<unknown> => channel.rpc.resumeTopfiConfigurationSecretReadForTest!();

  it("lässt auf sich warten: bis dahin gilt überall der alte Stand, danach beides", async () => {
    const { channel, first } = await stage();
    await withTopfi(channel, "main");
    await save(channel, "main", { widgets: [meant(first, { shown: true })] });
    const news = await pageOf(channel, "main");
    const before = await everything(channel);
    await defer(channel);
    const saving = put(channel, "main", { widgets: [meant(first, move(DEFAULT_WIDGET_PLACE, { x: 40 }))], topfi: move(topfiPlace(), { x: 10 }) });
    await waits(channel);
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
    await resume(channel);
    expect((await saving).status).toBe(204);
    const messages = await news();
    expect(kinds(messages)).toEqual(["widgets", "topfi_config"]);
    expect(shown(messages[0]!)).toEqual([[first.id, { ...DEFAULT_WIDGET_PLACE, x: 40 }]]);
    expect(messages[1]!.src).toBe(srcFor({ ...EMBED, x: 192 }, MAIN_SIZE));
  });

  it("wird es dabei ersetzt, gilt das neue", async () => {
    const { channel } = await stage();
    await withTopfi(channel, "main");
    const news = await pageOf(channel, "main");
    await defer(channel);
    const saving = put(channel, "main", { topfi: move(topfiPlace(), { x: 10 }) });
    await waits(channel);
    await call(channel, "PUT", "/topfi/secrets", { overlay_url: OVERLAY_URL.replace("widget-secret", "neu"), api_url: "https://topfi.example",
      api_key: "api-secret" });
    await resume(channel);
    expect((await saving).status).toBe(204);
    const configs = (await news()).filter(({ t }) => t === "topfi_config");
    expect(configs.at(-1)!.src).toContain("topfiX=192");
    for (const { src } of configs) expect(src).toContain("key=neu");
  });

  it("nicht entschlüsselbar: Die Widgets kommen trotzdem", async () => {
    const { channel, first } = await stage();
    await withTopfi(channel, "main");
    const news = await pageOf(channel, "main");
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.ct', 'AAAA') WHERE key = 'topfi_secret'");
    await save(channel, "main", { widgets: [meant(first, { shown: true })], topfi: move(topfiPlace(), { x: 10 }) });
    const messages = await news();
    expect(kinds(messages)).toEqual(["widgets", "topfi_config"]);
    expect(shown(messages[0]!)).toHaveLength(1);
    expect(messages[1]!.src).toBeNull();
    expect((await topfiOf(channel)).embed.x).toBe(192);
  });
});

describe("ganz oder gar nicht", () => {
  it("ein Widget ohne Chat unter fünf Änderungen hält alles auf", async () => {
    const { channel, irl, one, words, first, second } = await stage();
    await save(channel, "main", { widgets: [meant(first, { shown: true })] });
    const news = await pageOf(channel, "main");
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    const before = await everything(channel);
    expect(await put(channel, "main", { size: { from: MAIN_SIZE, to: SQUARE }, alerts: [meant(one, { on: false, ...move(FRAME, { x: 1 }) })],
      widgets: [meant(second, { shown: true }), meant(first, { shown: false }), meant(words, { shown: true })] }))
      .toEqual(refused(409, "chat_unavailable", { kind: "widget", id: words.id }));
    expect(await everything(channel)).toEqual(before);
    expect(await news()).toEqual([]);
    expect(await sizeOf(channel, irl.key)).toEqual({ w: irl.w, h: irl.h });
  });

  it("eine laufende Runde zählt nach einer Ablehnung weiter", async () => {
    const { channel, words, second } = await stage();
    const empty = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Leer" }));
    await save(channel, "main", { widgets: [meant(words, { shown: true })] });
    await write(channel, ANNA, "ja");
    expect(await put(channel, "main", { widgets: [meant(words, { shown: false }), meant(second, { shown: true }), meant(empty, { shown: true })] }))
      .toEqual(refused(409, "widget_empty", { kind: "widget", id: empty.id }));
    await write(channel, BEN, "ja");
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja"] });
  });

  it("lässt sich die Änderung nicht festhalten, bleibt alles", async () => {
    const { channel, one, first } = await stage();
    await sql(channel, "CREATE TRIGGER no_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'no'); END");
    const before = await everything(channel);
    expect(await put(channel, "main", { alerts: [meant(one, { on: false })], widgets: [meant(first, { shown: true })] }))
      .toEqual(refused(500, "change_log_failed"));
    expect(await everything(channel)).toEqual(before);
  });
});

describe("Widgets", () => {
  it("nur verschoben: Eingeblendetes bleibt, auch ohne Chat, Ausgeblendetes bleibt aus, die Runde läuft weiter", async () => {
    const { channel, words, first } = await stage();
    await save(channel, "main", { widgets: [meant(words, { shown: true })] });
    await write(channel, ANNA, "ja");
    const before = await live(channel);
    const news = await pageOf(channel, "main");
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    // Its eye is as it should be, so nobody asks whether it could be shown.
    await save(channel, "main", { widgets: [meant(words, { shown: true, ...move(DEFAULT_WIDGET_PLACE, { x: 50 }) }),
      meant(first, move(DEFAULT_WIDGET_PLACE, { x: 60 }))] });
    expect(await live(channel)).toEqual(before);
    expect((await news()).map(shown)).toEqual([[[words.id, { ...DEFAULT_WIDGET_PLACE, x: 50 }]]]);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
  });

  it("nur Verstecktes verschoben: Die Seiten erfahren nichts", async () => {
    const { channel, first } = await stage();
    const news = await pageOf(channel, "main");
    await save(channel, "main", { widgets: [meant(first, move(DEFAULT_WIDGET_PLACE, { x: 60 }))] });
    expect(await news()).toEqual([]);
  });

  it("nur Augen: kein Eintrag, gleiche Revision, eine Nachricht", async () => {
    const { channel, words, first, second } = await stage();
    await call(channel, "POST", `/widgets/${String(second.id)}/show`);
    const seq = await lastSeq(channel);
    const news = await pageOf(channel, "main");
    await save(channel, "main", { widgets: [meant(words, { shown: true }), meant(first, { shown: true }), meant(second, { shown: false })] });
    expect(await entriesAfter(channel, seq)).toEqual([]);
    for (const widget of [words, first, second]) expect((await widgetOf(channel, widget)).revision).toBe(widget.revision);
    expect((await news()).map((message) => shown(message).map((item) => (item as unknown[])[0]))).toEqual([[words.id, first.id]]);
  });

  it("hinzufügen und einblenden", async () => {
    const { channel, irl, second } = await stage();
    const news = await pageOf(channel, irl);
    await save(channel, irl.key, { widgets: [meant(second, { placed: true, shown: true })] });
    expect(await widgetOf(channel, second)).toMatchObject({ revision: second.revision + 1, shown_in: [irl.key] });
    expect((await news()).map(shown)).toEqual([[[second.id, DEFAULT_WIDGET_PLACE]]]);
  });

  it("hinzugefügt liegt es am Standardplatz, genannte Felder gelten ohne Konflikt; liegt es schon hier, zählt der Vergleich", async () => {
    const { channel, irl, second } = await stage();
    const placeHere = async (): Promise<unknown> => placeIn(await widgetOf(channel, second), irl.key)?.place;
    // Not where it is in the first scene.
    await save(channel, "main", { widgets: [meant(second, move(DEFAULT_WIDGET_PLACE, { x: 70, y: 70, sw: 7 }))] });
    await save(channel, irl.key, { widgets: [meant(second, { placed: true })] });
    expect(await placeHere()).toEqual(DEFAULT_WIDGET_PLACE);
    await save(channel, irl.key, { widgets: [meant(second, { placed: false })] });
    expect(await placeHere()).toBeUndefined();
    await save(channel, irl.key, { widgets: [meant(second, { placed: true, x: change(99, 12) })] });
    expect(await placeHere()).toEqual({ ...DEFAULT_WIDGET_PLACE, x: 12 });
    expect(await put(channel, irl.key, { widgets: [meant(second, { placed: true, ...move(DEFAULT_WIDGET_PLACE, { x: 40 }) })] }))
      .toEqual(refused(409, "revision_conflict", { kind: "widget", id: second.id }));
    await save(channel, irl.key, { widgets: [meant(second, { placed: true, ...move(DEFAULT_WIDGET_PLACE, { x: 12, y: 40 }) })] });
    expect(await placeHere()).toEqual({ ...DEFAULT_WIDGET_PLACE, x: 12, y: 40 });
  });

  it("herausnehmen, während es läuft: In der anderen Szene geht der Lauf weiter, mit der letzten endet er", async () => {
    const { channel, irl, words } = await stage();
    await call(channel, "POST", `/widgets/${String(words.id)}/show`);
    await write(channel, ANNA, "ja");
    const run = await live(channel);
    const news = await pageOf(channel, "main");
    await save(channel, "main", { widgets: [meant(words, { placed: false })] });
    expect((await news()).map(shown)).toEqual([[]]);
    expect(await live(channel)).toEqual(run);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
    expect(await widgetOf(channel, words)).toMatchObject({ shown_in: [irl.key], places: [{ overlay: irl.key }] });
    await save(channel, irl.key, { widgets: [meant(words, { placed: false })] });
    expect(await live(channel)).toEqual([]);
    expect(await votes(channel)).toBeNull();
  });

  it("läuft es schon in einer anderen Szene, kommt diese zum Lauf dazu", async () => {
    const { channel, irl, words } = await stage();
    await save(channel, irl.key, { widgets: [meant(words, { shown: true })] });
    await write(channel, ANNA, "ja");
    const run = await live(channel);
    await save(channel, "main", { widgets: [meant(words, { shown: true })] });
    expect(await live(channel)).toEqual(run);
    expect((await widgetOf(channel, words)).shown_in).toEqual(["main", irl.key]);
    expect(await votes(channel)).toEqual({ [ANNA]: ["ja"] });
    await save(channel, irl.key, { widgets: [meant(words, { shown: false })] });
    expect((await widgetOf(channel, words)).shown_in).toEqual(["main"]);
  });

  it("nicht mehr hier: Verschieben und Einblenden scheitern, Ausblenden und Herausnehmen sind schon erreicht", async () => {
    const { channel, irl, second } = await stage();
    const before = await everything(channel);
    for (const wanted of [{ shown: true }, move(DEFAULT_WIDGET_PLACE, { x: 5 })]) {
      expect(await put(channel, irl.key, { widgets: [meant(second, wanted)] }))
        .toEqual(refused(409, "widget_not_placed", { kind: "widget", id: second.id }));
    }
    await save(channel, irl.key, { widgets: [meant(second, { shown: false })] });
    await save(channel, irl.key, { widgets: [meant(second, { placed: false })] });
    expect(await everything(channel)).toEqual(before);
  });

  it("liegt es schon in so vielen Szenen, wie gehen, kommt keine dazu", async () => {
    const { channel, irl, second } = await stage();
    const keys: string[] = [];
    for (let index = 1; index < WIDGET_PLACE_LIMIT; index += 1) keys.push((await addOverlay(channel.id, { name: `Szene ${String(index)}` })).key);
    for (const key of keys) await addPlace(channel, second, key);
    expect(await put(channel, irl.key, { widgets: [meant(second, { placed: true })] }))
      .toEqual(refused(409, "widget_place_limit", { kind: "widget", id: second.id }));
  });

  it("gesperrt lässt sich nichts einblenden", async () => {
    const { channel, first } = await stage();
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (object: unknown) => {
      (object as { isSuspended(): boolean }).isSuspended = () => true;
    });
    expect(await put(channel, "main", { widgets: [meant(first, { shown: true })] }))
      .toEqual(refused(409, "channel_suspended", { kind: "widget", id: first.id }));
  });
});

describe("Vergleich je Feld", () => {
  it("fremde Änderungen an anderem stören nicht und bleiben", async () => {
    const { channel, one, first } = await stage();
    await withTopfi(channel, "main");
    const alert = await call(channel, "PUT", `/alerts/${String(one.id)}`, { name: "Umbenannt", doc: { ...one.doc, volume: 0.25 }, ...identity(one) });
    const widget = await call(channel, "PUT", `/widgets/${String(first.id)}`, { name: "Neu", settings: { ...first.settings, rotate_s: 30 }, ...identity(first) });
    await call(channel, "PUT", "/config", { queue_max: 7, expected_revision: (await configOf(channel)).revision });
    await call(channel, "PUT", "/topfi", { embed: { subtitles: false } });
    await save(channel, "main", { size: { from: MAIN_SIZE, to: { w: 1_000, h: 700 } }, alerts: [meant(one, move(FRAME, { x: 1 }))],
      widgets: [meant(first, move(DEFAULT_WIDGET_PLACE, { x: 1 }))], topfi: move(topfiPlace(), { x: 10 }) });
    expect(await alertOf(channel, one)).toMatchObject({ name: "Umbenannt", revision: alert.revision + 1, doc: { volume: 0.25, frame: { ...FRAME, x: 1 } } });
    expect(await widgetOf(channel, first)).toMatchObject({ name: "Neu", revision: widget.revision + 1, settings: { rotate_s: 30 }, place: { x: 1 } });
    expect((await configOf(channel)).config).toMatchObject({ queue_max: 7, alert_box: { preset: "custom", w: 1_000, h: 700 } });
    expect((await topfiOf(channel)).embed).toEqual({ ...EMBED, x: 192, subtitles: false });
  });

  describe.each(["main", "irl"] as const)("in %s", (where) => {
    /** What A saw, what B stores meanwhile, and what is there after A has saved. */
    async function shared() {
      const test = await stage();
      const key = where === "main" ? "main" : test.irl.key;
      if (where === "irl") await placeAlert(test.channel.id, key, test.one.id as number, { on: false, x: FRAME.x, y: FRAME.y, sw: FRAME.sw });
      await withTopfi(test.channel, key);
      const widgetAt = where === "main" ? DEFAULT_WIDGET_PLACE : PLACED;
      const cases = [
        { kind: "alert", id: test.one.id as unknown, from: FRAME as Json, body: (fields: Json): Json => ({ alerts: [meant(test.one, fields)] }),
          read: async () => placeIn(await alertOf(test.channel, test.one), key)!.place as Json },
        { kind: "widget", id: test.first.id as unknown, from: widgetAt as Json, body: (fields: Json): Json => ({ widgets: [meant(test.first, fields)] }),
          read: async () => placeIn(await widgetOf(test.channel, test.first), key)!.place as Json },
        { kind: "topfi", id: undefined, from: topfiPlace(), body: (fields: Json): Json => ({ topfi: fields }),
          read: async () => (await topfiOf(test.channel)).scene_place as Json }
      ];
      return { ...test, key, cases };
    }

    it("eine andere Koordinate geändert: beides steht da", async () => {
      const { channel, key, cases } = await shared();
      for (const { from, body, read } of cases) {
        await save(channel, key, body(move(from, { sw: 30 })));
        await save(channel, key, body(move(from, { x: 25 })));
        const { x, y, sw } = await read();
        expect([x, sw]).toEqual([25, 30]);
        expect(y).toBeCloseTo(from.y as number, 10);
      }
    });

    it("dieselbe geändert: nichts geschieht, und die Antwort nennt das Element", async () => {
      const { channel, key, cases } = await shared();
      for (const { from, body } of cases) await save(channel, key, body(move(from, { x: 25 })));
      const before = await everything(channel);
      for (const { kind, id, from, body } of cases) {
        expect(await put(channel, key, body(move(from, { x: 30, y: 10 })))).toEqual(refused(409, "revision_conflict", { kind, ...(id ? { id } : {}) }));
      }
      expect(await everything(channel)).toEqual(before);
    });

    it("schon am Ziel: kein Eintrag, keine Nachricht, keine Revision", async () => {
      const { channel, key, irl, cases, one } = await shared();
      const size = where === "main" ? MAIN_SIZE : { w: irl.w, h: irl.h };
      const resize = { size: { from: size, to: SQUARE } };
      const all = Object.assign({}, resize, ...cases.map(({ from, body }) => body(move(from, { x: 25 })))) as Json;
      if (where === "irl") Object.assign((all.alerts as Json[])[0]!, { placed: true, on: true });
      await save(channel, key, all);
      const news = await pageOf(channel, where === "main" ? "main" : irl);
      const before = await everything(channel);
      await save(channel, key, all);
      expect(await everything(channel)).toEqual(before);
      expect(await news()).toEqual([]);
      expect((await alertOf(channel, one)).revision).toBe(one.revision + 1);
    });

    it("die Größe: andere Größe dazwischen ist ein Konflikt, Alert ohne Rahmen rechnet mit der neuen", async () => {
      const { channel, key, irl } = await shared();
      const plain = await framed(channel, "Ohne Rahmen", null);
      const size = where === "main" ? MAIN_SIZE : { w: irl.w, h: irl.h };
      const revision = async (): Promise<unknown> => where === "main" ? (await configOf(channel)).revision
        : (await sql(channel, "SELECT revision FROM overlay WHERE record_id = ?", irl.key))[0]!.revision;
      const old = await revision() as number;
      await save(channel, key, { size: { from: size, to: { w: 1_600, h: 400 } }, alerts: [meant(plain, { placed: true, ...move({ y: 0 }, { y: 10 }) })] });
      expect(await revision()).toBe(old + 1);
      expect(await sizeOf(channel, key)).toEqual({ w: 1_600, h: 400 });
      if (where === "main") {
        expect((await configOf(channel)).config.alert_box).toEqual({ preset: "4:1", w: 1_600, h: 400 });
        expect((await alertOf(channel, plain)).doc.frame).toEqual({ w: 1_600, h: 400, x: 0, y: 10, sw: 100 });
      } else expect(placeIn(await alertOf(channel, plain), key)).toMatchObject({ on: true, place: { x: 0, y: 10, sw: 100 } });
      const before = await everything(channel);
      expect(await put(channel, key, { size: { from: size, to: SQUARE } })).toEqual(refused(409, "revision_conflict"));
      expect(await everything(channel)).toEqual(before);
    });
  });

  it("Topfi passt mit der fremden Breite nicht mehr ins Bild: Konflikt; selbst zu groß geschickt: ungültig", async () => {
    const { channel } = await stage();
    await withTopfi(channel, "main");
    const from = topfiPlace();
    await save(channel, "main", { topfi: move(from, { sw: 40, y: 0 }) });
    const before = await everything(channel);
    // Fine with the 26.6 % this one still sees, but not with 40 %.
    const at = topfiPlace({ ...EMBED, foot: 768, size: 768 });
    expect(await put(channel, "main", { topfi: move(at, { y: 50 }) })).toEqual(refused(409, "revision_conflict", { kind: "topfi" }));
    expect(await put(channel, "main", { topfi: move(at, { y: 50, sw: 45 }) })).toEqual(invalid("topfi", "range"));
    expect(await everything(channel)).toEqual(before);
  });

  it("Topfi vergleicht nach der Rundung auf Pixel", async () => {
    const { channel } = await stage();
    await withTopfi(channel, "main");
    // 10.01 % are 192.192 pixels.
    await save(channel, "main", { topfi: move(topfiPlace(), { x: 10.01 }) });
    const seq = await lastSeq(channel);
    await save(channel, "main", { topfi: move(topfiPlace(), { x: 10.01 }) });
    expect(await lastSeq(channel)).toBe(seq);
    await save(channel, "main", { topfi: { x: change(10.01, 20) } });
    expect((await topfiOf(channel)).embed).toEqual({ ...EMBED, x: 384 });
  });

  it("Topfi liegt woanders", async () => {
    const { channel, irl } = await stage();
    await withTopfi(channel, irl.key);
    const before = await everything(channel);
    expect(await put(channel, "main", { topfi: move(topfiPlace(), { x: 10 }) })).toEqual(refused(409, "revision_conflict", { kind: "topfi" }));
    expect(await everything(channel)).toEqual(before);
  });

  it("die Nummer gehört nach einem Import einem anderen, auch bei gleichen Koordinaten", async () => {
    const { channel, one, first } = await stage();
    const [alertId, widgetId] = [crypto.randomUUID(), crypto.randomUUID()];
    await sql(channel, "UPDATE alert SET record_id = ? WHERE id = ?", alertId, one.id as number);
    await sql(channel, "UPDATE widget SET record_id = ? WHERE id = ?", widgetId, first.id as number);
    const before = await everything(channel);
    expect(await put(channel, "main", { alerts: [meant(one, move(FRAME, { x: 12.5 }))] }))
      .toEqual(refused(409, "record_identity_conflict", { kind: "alert", id: one.id, revision: one.revision, record_id: alertId }));
    expect(await put(channel, "main", { widgets: [meant(first, { shown: false })] }))
      .toEqual(refused(409, "record_identity_conflict", { kind: "widget", id: first.id, revision: first.revision, record_id: widgetId }));
    expect(await everything(channel)).toEqual(before);
  });
});

describe("Alerts", () => {
  it("in einer weiteren Szene bleibt der Schalter beim Verschieben und der Platz beim Schalten", async () => {
    const { channel, irl, one } = await stage();
    const here = async (): Promise<unknown> => placeIn(await alertOf(channel, one), irl.key);
    await save(channel, irl.key, { alerts: [meant(one, { placed: true, on: false, ...move(FRAME, { x: 30 }) })] });
    expect(await here()).toEqual({ overlay: irl.key, on: false, place: { x: 30, y: 20, sw: 40 } });
    await save(channel, irl.key, { alerts: [meant(one, { on: true })] });
    await save(channel, irl.key, { alerts: [meant(one, move({ sw: 40 }, { sw: 50 }))] });
    expect(await here()).toEqual({ overlay: irl.key, on: true, place: { x: 30, y: 20, sw: 50 } });
    expect((await alertOf(channel, one)).doc).toEqual(one.doc);
  });

  it("ein Dokument, das mit dem Rahmen zu groß würde, hält alles auf", async () => {
    const { channel, one, first } = await stage();
    const full = await framed(channel, "Voll", null);
    const base = documentWith(null);
    const free = 64 * 1024 - new TextEncoder().encode(JSON.stringify(base)).byteLength;
    await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify({ ...base, ai: { enabled: false, prompt: "x".repeat(free) } }), full.id as number);
    const before = await everything(channel);
    expect(await put(channel, "main", { alerts: [meant(one, { on: false }), meant(full, move({ x: 0 }, { x: 5 }))], widgets: [meant(first, { shown: true })] }))
      .toEqual(invalid("alerts[1].doc", "document_too_large", { kind: "alert", id: full.id }));
    expect(await everything(channel)).toEqual(before);
    await save(channel, "main", { alerts: [meant(full, { on: false })] });
  });

  it("verliert ein wartendes Ereignis seine letzte Szene, bekommt es seinen Weckruf", async () => {
    const test = await deliverySetup();
    await test.instance.setDeliveryOverlaysForTest(null);
    const owner = await person(test.channelId, `inhalt_${test.channelId}`.slice(0, 25));
    await directory().addChannel({ broadcasterId: owner.id, login: owner.login, displayName: owner.login, createdBy: owner.id });
    const channel: Channel = { ...owner, rpc: test.stub as unknown as Channel["rpc"] };
    const irl = await addOverlay(channel.id);
    await placeAlert(channel.id, irl.key, test.alertId, { x: 1, y: 2, sw: 3 });
    await placeAlert(channel.id, "main", test.alertId, { on: false });
    await test.enqueue("wartet");
    // Nothing else of a new channel is due any more.
    await planAlarms(channel);
    await runInDurableObject(test.stub, async (_object, state) => { await state.storage.setAlarm(Date.now() + 600_000); });
    await save(channel, irl.key, { alerts: [meant(await alertOf(channel, { id: test.alertId }), { on: false })] });
    expect(await alarmAt(channel)).toBeLessThanOrEqual(Date.now());
    await channel.rpc.suppressAlarmsForTest!(true);
  });
});

describe("Topfi verlegen", () => {
  const moving = (from: string, fields: Json = {}): Json => ({ topfi: { placed: true, from, ...fields } });
  const storedIn = async (channel: Channel): Promise<unknown> => JSON.parse(String((await sql(channel,
    "SELECT value FROM kv WHERE key = 'topfi'"))[0]!.value)).overlay ?? "main";
  const configs = (messages: Json[]): Json[] => messages.filter(({ t }) => t === "topfi_config");

  it.each(["main", "irl"] as const)("zieht aus der gesehenen Szene her, ohne Platzfelder wie über die eigene Route (aus %s)", async (source) => {
    const { channel, irl } = await stage();
    const [from, to] = source === "main" ? ["main", irl.key] : [irl.key, "main"];
    await withTopfi(channel, from);
    const [mainPage, irlPage] = [await pageOf(channel, "main"), await pageOf(channel, irl)];
    const seq = await lastSeq(channel);
    await save(channel, to, moving(from));
    expect(await storedIn(channel)).toBe(to);
    expect((await topfiOf(channel)).embed).toEqual(EMBED);
    expect((await entriesAfter(channel, seq)).map((entry) => [entry.action, entry.kind, entry.key]))
      .toEqual([["update", "settings", "topfi"]]);
    const [old, now] = source === "main" ? [await mainPage(), await irlPage()] : [await irlPage(), await mainPage()];
    expect(configs(old).map(({ src }) => src)).toEqual([null]);
    const size = to === "main" ? MAIN_SIZE : { w: irl.w, h: irl.h };
    expect(configs(now)).toEqual([expect.objectContaining({ src: srcFor(EMBED, size), scene: size })]);
  });

  it("nimmt Platz und neue Größe der Zielszene im selben Auftrag mit, in einem Eintrag", async () => {
    const { channel, irl, first } = await stage();
    await withTopfi(channel, "main");
    const page = await pageOf(channel, irl);
    const seq = await lastSeq(channel);
    await save(channel, irl.key, { size: { from: { w: irl.w, h: irl.h }, to: SQUARE },
      widgets: [meant(first, move(PLACED, { x: 9 }))], ...moving("main", move(topfiPlace(), { x: 10 })) });
    const embed = { ...EMBED, x: 192 };
    expect(await storedIn(channel)).toBe(irl.key);
    expect(await topfiOf(channel)).toMatchObject({ embed, scene_place: topfiScenePlacement(embed, SQUARE) });
    const entries = await entriesAfter(channel, seq);
    expect(new Set(entries.map((entry) => entry.seq)).size).toBe(1);
    expect(entries.map((entry) => entry.kind)).toEqual(["overlay", "widget", "settings"]);
    expect(configs(await page())).toEqual([expect.objectContaining({ src: srcFor(embed, SQUARE), scene: SQUARE })]);
  });

  it("vergleicht die Platzfelder auch beim Umzug: Ein inzwischen anderer Platz ist ein Konflikt", async () => {
    const { channel, irl } = await stage();
    await withTopfi(channel, "main");
    const seen = topfiPlace();
    await save(channel, "main", { topfi: move(seen, { x: 25 }) });
    const before = await everything(channel);
    expect(await put(channel, irl.key, moving("main", move(seen, { x: 10 }))))
      .toEqual(refused(409, "revision_conflict", { kind: "topfi" }));
    expect(await everything(channel)).toEqual(before);
    // Another field than the one moved meanwhile: both stand.
    await save(channel, irl.key, moving("main", move(seen, { sw: 30 })));
    expect((await topfiOf(channel)).embed).toEqual({ ...EMBED, x: 480, size: 576, foot: 884 });
  });

  it("liegt er schon hier, gibt es nichts zu verlegen, und die Platzfelder gelten wie sonst", async () => {
    const { channel, irl } = await stage();
    await withTopfi(channel, irl.key);
    const page = await pageOf(channel, irl);
    const before = await everything(channel);
    // A repeated request names the scene it was in before.
    for (const from of ["main", irl.key, "weg"]) await save(channel, irl.key, moving(from));
    expect(await everything(channel)).toEqual(before);
    expect(await page()).toEqual([]);
    await save(channel, irl.key, moving("main", move(topfiPlace(), { x: 10 })));
    expect((await topfiOf(channel)).embed).toEqual({ ...EMBED, x: 192 });
    expect(await storedIn(channel)).toBe(irl.key);
  });

  it("liegt er weder hier noch in der gesehenen Szene, ist das ein Konflikt", async () => {
    const { channel, irl, first } = await stage();
    const gaming = await addOverlay(channel.id, { name: "Gaming" });
    await withTopfi(channel, gaming.key);
    const gone = await addOverlay(channel.id, { name: "Weg" });
    await removeOverlay(channel.id, gone.key);
    const before = await everything(channel);
    for (const from of ["main", irl.key, gone.key, "unbekannt"]) {
      expect(await put(channel, irl.key, { widgets: [meant(first, { shown: true })], ...moving(from) }), from)
        .toEqual(refused(409, "revision_conflict", { kind: "topfi" }));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("verlangt `placed: true` zusammen mit der gesehenen Szene", async () => {
    const { channel, irl } = await stage();
    await withTopfi(channel, "main");
    const before = await everything(channel);
    const cases: Array<[Json, string, string]> = [
      [{ placed: true }, "topfi.from", "text"], [{ placed: true, from: 7 }, "topfi.from", "text"],
      [{ placed: true, from: "" }, "topfi.from", "text"], [{ from: "main" }, "topfi.placed", "required"],
      [{ placed: false, from: "main" }, "topfi.placed", "required"], [{ placed: "yes", from: "main" }, "topfi.placed", "required"]
    ];
    for (const [topfi, field, code] of cases) expect(await put(channel, irl.key, { topfi }), JSON.stringify(topfi)).toEqual(invalid(field, code));
    expect(await everything(channel)).toEqual(before);
  });
});

describe("Größe einer weiteren Szene", () => {
  it("steht mit dem alten Stand in einem Eintrag und lässt Adresse und Plätze, wie sie sind", async () => {
    const { channel, irl, one } = await stage();
    await placeAlert(channel.id, irl.key, one.id as number, { x: 5, y: 6, sw: 7 });
    const stored = async (): Promise<Json> => (await sql(channel, "SELECT * FROM overlay WHERE record_id = ?", irl.key))[0]!;
    const places = async (): Promise<Json[]> => [...await sql(channel, "SELECT * FROM overlay_alert"), ...await sql(channel, "SELECT * FROM widget_place")];
    const [before, placed, seq] = [await stored(), await places(), await lastSeq(channel)];
    await save(channel, irl.key, { size: { from: { w: irl.w, h: irl.h }, to: { w: 720, h: irl.h } } });
    expect(await stored()).toEqual({ ...before, w: 720, revision: (before.revision as number) + 1, updated_at: expect.any(Number) });
    expect(await places()).toEqual(placed);
    expect(await entriesAfter(channel, seq)).toMatchObject([{ action: "update", kind: "overlay", key: irl.key }]);
    const [{ summary, state }] = await sql(channel, "SELECT summary, before AS state FROM change_element WHERE seq > ?", seq) as [Json];
    expect(JSON.parse(summary as string)).toEqual({ fields: ["w"] });
    // The link id is no part of a state.
    const kept = Object.fromEntries(Object.entries(before).filter(([column]) => column !== "link_id"));
    expect(JSON.parse(state as string)).toEqual(kept);
  });

  it("gibt Topfi nur in seiner Szene eine neue Fassung, in derselben Transaktion", async () => {
    const { channel, irl } = await stage();
    const gaming = await addOverlay(channel.id, { name: "Gaming" });
    await withTopfi(channel, irl.key);
    const version = async (): Promise<number> =>
      Number((await sql(channel, "SELECT value FROM kv WHERE key = 'topfi_overlay_config_version'"))[0]!.value);
    const resize = (scene: TestOverlay): Json => ({ size: { from: { w: scene.w, h: scene.h }, to: { w: 720, h: scene.h } } });
    const before = await version();
    await sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON kv WHEN NEW.key = 'topfi_overlay_config_version'
      BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
    const unchanged = await everything(channel);
    await expect(put(channel, irl.key, resize(irl))).rejects.toThrow();
    expect(await everything(channel)).toEqual(unchanged);
    await sql(channel, "DROP TRIGGER abbruch");
    await save(channel, gaming.key, resize(gaming));
    expect(await version()).toBe(before);
    await save(channel, irl.key, resize(irl));
    expect(await version()).toBe(before + 1);
  });
});

describe("von selbst einblenden", () => {
  const auto = (widget: Json, more: Json = {}): Json => meant(widget, { placed: true, shown: "auto", ...more });
  const saved = (...notShown: Array<[Json, string]>): unknown =>
    ({ status: 200, body: { not_shown: notShown.map(([{ id, record_id }, reason]) => ({ id, record_id, reason })) } });
  const emptyBanner = async (channel: Channel): Promise<Json> => widgetInFirstScene(channel.id,
    await call(channel, "POST", "/widgets", { kind: "text_image", name: "Leer" }));

  it("ohne Chat bleibt es aus, alles andere wird gespeichert; ausdrücklich eingeblendet hält es alles auf", async () => {
    const { channel, irl, one, words } = await stage();
    await save(channel, irl.key, { widgets: [meant(words, { placed: false })] });
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    const size = { from: { w: irl.w, h: irl.h }, to: SQUARE };
    const alerts = [meant(one, { placed: true, ...move(FRAME, { x: 5 }) })];
    const news = await pageOf(channel, irl);
    const before = await everything(channel);
    expect(await put(channel, irl.key, { size, alerts, widgets: [meant(words, { placed: true, shown: true })] }))
      .toEqual(refused(409, "chat_unavailable", { kind: "widget", id: words.id }));
    expect(await everything(channel)).toEqual(before);

    expect(await put(channel, irl.key, { size, alerts, widgets: [auto(words)] })).toEqual(saved([words, "chat_unavailable"]));
    expect(await sizeOf(channel, irl.key)).toEqual(SQUARE);
    expect(placeIn(await alertOf(channel, one), irl.key)).toMatchObject({ on: true, place: { x: 5 } });
    expect(await widgetOf(channel, words)).toMatchObject({ shown_in: [], places: [{ overlay: "main" }, { overlay: irl.key }] });
    expect(await live(channel)).toEqual([]);
    expect((await news()).map(shown)).toEqual([[]]);
  });

  it("geht es, ist es an, und die Antwort nennt nichts", async () => {
    const { channel, irl, second } = await stage();
    const news = await pageOf(channel, irl);
    expect(await put(channel, irl.key, { widgets: [auto(second)] })).toEqual(saved());
    expect(await widgetOf(channel, second)).toMatchObject({ shown_in: [irl.key] });
    expect((await news()).map(shown)).toEqual([[[second.id, DEFAULT_WIDGET_PLACE]]]);
  });

  it("nennt nur, was ausblieb; was leer ist, bleibt aus", async () => {
    const { channel, irl, second } = await stage();
    const empty = await emptyBanner(channel);
    expect(await put(channel, irl.key, { widgets: [auto(empty), auto(second)] })).toEqual(saved([empty, "widget_empty"]));
    expect(await widgetOf(channel, empty)).toMatchObject({ shown_in: [], places: [{ overlay: "main" }, { overlay: irl.key }] });
    expect(await widgetOf(channel, second)).toMatchObject({ shown_in: [irl.key] });
  });

  it("zählt der Stand nach dem neuen Inhalt", async () => {
    const { channel, irl } = await stage();
    const empty = await emptyBanner(channel);
    const { content_print: from } = await widgetOf(channel, empty);
    const settings = { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Da" }] };
    expect(await put(channel, irl.key, { widgets: [auto(empty, { content: { from, settings } })] })).toEqual(saved());
    expect(await widgetOf(channel, empty)).toMatchObject({ shown_in: [irl.key] });
  });

  it("lag es schon hier, bleibt sein Auge", async () => {
    const { channel, irl, words, first } = await stage();
    await save(channel, irl.key, { widgets: [meant(first, { shown: true })] });
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    expect(await put(channel, irl.key, { widgets: [auto(words), auto(first)] })).toEqual(saved());
    expect((await widgetOf(channel, words)).shown_in).toEqual([]);
    expect((await widgetOf(channel, first)).shown_in).toEqual([irl.key]);
  });

  it("jeder andere Grund hält alles auf", async () => {
    const { channel, irl, one, second } = await stage();
    const body = { alerts: [meant(one, { placed: true })], widgets: [auto(second)] };
    await sql(channel, "UPDATE widget SET kind = 'zukunft' WHERE id = ?", second.id);
    const before = await everything(channel);
    expect(await put(channel, irl.key, body)).toEqual(refused(400, "widget_kind_unknown", { kind: "widget", id: second.id }));
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (object: unknown) => {
      (object as { isSuspended(): boolean }).isSuspended = () => true;
    });
    expect(await put(channel, irl.key, body)).toEqual(refused(409, "channel_suspended", { kind: "widget", id: second.id }));
    expect(await everything(channel)).toEqual(before);
  });

  it("geht nur zusammen mit dem Hinzufügen", async () => {
    const { channel, irl, second } = await stage();
    const before = await everything(channel);
    for (const more of [{}, { placed: false }]) {
      expect(await put(channel, irl.key, { widgets: [meant(second, { shown: "auto", ...more })] }))
        .toEqual(invalid("widgets[0].placed", "required"));
    }
    for (const value of ["yes", 1, null]) {
      expect(await put(channel, irl.key, { widgets: [meant(second, { placed: true, shown: value })] }))
        .toEqual(invalid("widgets[0].shown", "boolean"));
    }
    expect(await everything(channel)).toEqual(before);
  });
});

describe("Anfrage", () => {
  it("lehnt ab, was nicht passt", async () => {
    const { channel, one, first } = await stage();
    const before = await everything(channel);
    const [alert, widget] = [meant(one, { on: true }), meant(first, { shown: true })];
    const cases: Array<[unknown, string, string]> = [
      [{}, "content", "required"], [{ name: "x" }, "name", "unknown_key"],
      [{ size: 5 }, "size", "shape"], [{ size: { from: MAIN_SIZE } }, "size", "shape"], [{ size: { from: MAIN_SIZE, to: { w: 500 } } }, "size", "shape"],
      [{ size: { from: MAIN_SIZE, to: { ...SQUARE, preset: "1:1" } } }, "size", "shape"],
      [{ size: { from: MAIN_SIZE, to: { w: 199, h: 500 } } }, "size.w", "range"], [{ size: { from: MAIN_SIZE, to: { w: 500, h: 500.5 } } }, "size.h", "range"],
      [{ alerts: "x" }, "alerts", "array_required"], [{ alerts: Array(101).fill(alert) }, "alerts", "alert_limit"],
      [{ alerts: [null] }, "alerts[0]", "object_required"], [{ alerts: [alert, alert] }, "alerts[1].id", "duplicate"],
      [{ alerts: [{ ...alert, id: "1" }] }, "alerts[0].id", "id"], [{ alerts: [{ id: one.id }] }, "alerts[0].record_id", "text"],
      [{ alerts: [{ ...alert, on: 1 }] }, "alerts[0].on", "boolean"], [{ alerts: [{ ...alert, shown: true }] }, "alerts[0].shown", "unknown_key"],
      [{ alerts: [{ ...alert, x: 5 }] }, "alerts[0].x", "shape"], [{ alerts: [{ ...alert, x: { from: 1 } }] }, "alerts[0].x", "shape"],
      [{ alerts: [{ ...alert, x: { from: 1, to: 2, by: 1 } }] }, "alerts[0].x", "shape"], [{ alerts: [{ ...alert, x: { from: "1", to: 2 } }] }, "alerts[0].x", "shape"],
      [{ alerts: [{ ...alert, x: change(1, -50.1) }] }, "alerts[0].x", "range"], [{ alerts: [{ ...alert, y: change(1, 150.1) }] }, "alerts[0].y", "range"],
      [{ alerts: [{ ...alert, sw: change(1, 0.9) }] }, "alerts[0].sw", "range"],
      [{ widgets: {} }, "widgets", "array_required"], [{ widgets: Array(21).fill(widget) }, "widgets", "widget_limit"],
      [{ widgets: [widget, widget] }, "widgets[1].id", "duplicate"], [{ widgets: [{ ...widget, on: true }] }, "widgets[0].on", "unknown_key"],
      [{ widgets: [{ ...widget, placed: null }] }, "widgets[0].placed", "boolean"], [{ widgets: [{ ...widget, sw: change(1, 151) }] }, "widgets[0].sw", "range"],
      [{ topfi: [] }, "topfi", "object_required"], [{ topfi: { on: true } }, "topfi.on", "unknown_key"],
      [{ topfi: { x: change(1, 101) } }, "topfi.x", "range"], [{ topfi: { sw: change(1, 5) } }, "topfi.sw", "range"], [{ topfi: { y: change(1, 95) } }, "topfi.y", "range"]
    ];
    for (const [body, field, code] of cases) expect(await put(channel, "main", body), JSON.stringify(body).slice(0, 200)).toEqual(invalid(field, code));
    expect(await put(channel, "main", { name: "x".repeat(400_000) })).toEqual(refused(413, "body_too_large"));
    expect(await everything(channel)).toEqual(before);
  });

  it("nennt, was es nicht mehr gibt", async () => {
    const { channel, irl, one, first } = await stage();
    const body = { alerts: [meant(one, { on: false })] };
    expect(await put(channel, "unbekannt", body)).toEqual(refused(404, "overlay_not_found"));
    expect(await put(channel, "main", { alerts: [{ id: 9_999, record_id: "x", on: true }] })).toEqual(refused(404, "alert_not_found", { kind: "alert", id: 9_999 }));
    expect(await put(channel, "main", { ...body, widgets: [{ id: 9_999, record_id: "x" }] })).toEqual(refused(404, "widget_not_found", { kind: "widget", id: 9_999 }));
    await removeOverlay(channel.id, irl.key);
    expect(await put(channel, irl.key, { widgets: [meant(first, { shown: false })] })).toEqual(refused(404, "overlay_not_found"));
    expect((await alertOf(channel, one)).revision).toBe(one.revision);
  });

  it("dürfen alle Rollen des Kanals, Fremde nicht", async () => {
    const { channel, irl, one } = await stage();
    for (const [index, by] of [channel, await addManager(channel), await person("9001", "super_admin")].entries()) {
      for (const key of ["main", irl.key]) expect((await put(channel, key, { alerts: [meant(one, { placed: true, on: index % 2 === 1 })] }, by)).status).toBe(204);
    }
    const { revision } = await alertOf(channel, one);
    expect((await put(channel, "main", { alerts: [meant(one, { on: true })] }, await person("9002", "fremd"))).status).toBe(404);
    expect((await alertOf(channel, one)).revision).toBe(revision);
  });

  it("hundert Alerts mit langen Zahlen passen hinein", async () => {
    const { channel, irl } = await stage();
    const missing = 100 - ((await call(channel, "GET", "/alerts")).alerts as Json[]).length;
    const doc = JSON.stringify({ ...documentWith(null), frame: { ...FRAME, x: -100 / 7, y: 100 / 3, sw: 100 / 3 } });
    for (let index = 0; index < missing; index += 1) {
      await sql(channel, "INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, 1, ?)", `Alert ${String(index)}`, doc, crypto.randomUUID());
    }
    const all = (await call(channel, "GET", "/alerts")).alerts as Json[];
    const content = { alerts: all.map((row) => {
      const { x, y, sw } = row.doc.frame as Record<Field, number> | undefined ?? { x: 0, y: 0, sw: 100 };
      return { id: row.id as number, record_id: row.record_id as string, placed: true, on: true,
        x: { from: x, to: -200 / 7 }, y: { from: y, to: 200 / 3 }, sw: { from: sw, to: 200 / 7 } };
    }) } satisfies SceneContent;
    await save(channel, irl.key, content);
    expect((await sql(channel, `SELECT COUNT(*) AS n FROM overlay_alert WHERE overlay = ? AND "on" = 1`, irl.key))[0]!.n).toBe(100);
  });
});
