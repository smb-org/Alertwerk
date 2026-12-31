import { describe, expect, it } from "vitest";
import { widgetMedia } from "../../src/channel/changes/references";
import { handleRequest } from "../../src/index";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { widgetInFirstScene } from "./first-scene";
import { addChannel, call, check, documentWith, element, lastSeq, manageChannels, planned, remove, send, sql,
  testEnv, video, type Channel, type Json } from "./restore-fixtures";
import { changeWidget, exported, exportOf, importInto, newWidget, openPage, show, stored, widgets, withoutReconciliation } from "./widget-fixtures";

// The images of „Text und Bild“ outside of the widget: in use, export and import, restoring, a replaced file.

manageChannels();
withoutReconciliation();

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

const settingsWith = (...items: Json[]): Json =>
  ({ ...defaultTextImageSettings(), items: items.map((item) => ({ ...defaultTextImageItem(), ...item })) });
const newBanner = async (channel: Channel, settings: Json, name = "Banner"): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name, settings }));
const image = (channel: Channel, name: string): Promise<number> => channel.rpc.insertMediaForTest!("image", name) as Promise<number>;
const usedBy = async (channel: Channel, id: number): Promise<Json[]> =>
  ((await call(channel, "GET", "/media")).media as Json[]).find((item) => item.id === id)!.used_by as Json[];
const settingsOf = async (channel: Channel): Promise<Json[]> => (await widgets(channel)).map((widget) => widget.settings as Json);
/** What the stored items show, whatever came of it on the way. */
const itemsOf = async (channel: Channel): Promise<Array<[number | null, string]>> =>
  ((await settingsOf(channel))[0]!.items as Json[]).map((item) => [item.media_id as number | null, item.text as string]);

async function trash(channel: Channel, id: number): Promise<number> {
  await call(channel, "DELETE", `/media/${String(id)}`);
  return lastSeq(channel);
}
/** Gone for good; only the history still knows its name. */
async function purge(channel: Channel, id: number): Promise<void> {
  await trash(channel, id);
  await sql(channel, "DELETE FROM media WHERE id = ?", id);
}
const inTrash = async (channel: Channel, id: number): Promise<boolean> =>
  (await sql(channel, "SELECT pending_deletion FROM media WHERE id = ?", id))[0]!.pending_deletion === 1;

async function restore(channel: Channel, seqs: number[], more: Json = {}): Promise<Json> {
  const plan = await check(channel, seqs, more);
  await call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id: plan.plan_id });
  return plan;
}

describe("widgetMedia", () => {
  it("names each image once, and skips what is unreadable", () => {
    expect(widgetMedia("text_image", { v: 1, items: [{ media_id: 7 }, { media_id: null }, { media_id: 3 }, { media_id: 7 }, null,
      "x", { media_id: "4" }, {}] })).toEqual([7, 3]);
    for (const settings of [null, [], {}, { items: null }, "{"]) expect(widgetMedia("text_image", settings)).toEqual([]);
    expect(widgetMedia("hot_words", { items: [{ media_id: 7 }] })).toEqual([]);
  });
});

describe("an image in a widget", () => {
  it("cannot be deleted, and the widget is named once, shown or not", async () => {
    const channel = await addChannel();
    const [logo, other] = [await image(channel, "logo"), await image(channel, "zweites")];
    const widget = await newBanner(channel, settingsWith({ media_id: logo }, { media_id: other }, { media_id: logo, text: "Hallo" }));
    const second = await newBanner(channel, settingsWith({ media_id: logo }), "Zweites");
    await newWidget(channel);
    const uses = [{ kind: "widget", id: widget.id, name: "Banner" }, { kind: "widget", id: second.id, name: "Zweites" }];
    expect(await usedBy(channel, logo)).toEqual(uses);
    expect(await usedBy(channel, other)).toEqual([uses[0]]);
    const refused = await send(channel, "DELETE", `/media/${String(logo)}`);
    expect([refused.status, await refused.json()]).toEqual([409, { error: "in_use", used_by: uses }]);
    expect(await inTrash(channel, logo)).toBe(false);

    await remove(channel, "/widgets", second);
    await changeWidget(channel, widget, { settings: settingsWith({ media_id: other }, { text: "Hallo" }) });
    expect(await usedBy(channel, logo)).toEqual([]);
    await trash(channel, logo);
    expect(await inTrash(channel, logo)).toBe(true);
    expect((await send(channel, "DELETE", `/media/${String(other)}`)).status).toBe(409);
  });

  it("is named in the history; Hot Words and a widget without images point to nothing", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const rows = [await newBanner(channel, settingsWith({ media_id: logo }, { text: "Hallo" })),
      await newBanner(channel, settingsWith({ text: "Hallo" }), "Text"), await newWidget(channel)];
    const refs: unknown[] = [];
    for (const row of rows) {
      const seq = await remove(channel, "/widgets", row);
      refs.push((await sql(channel, "SELECT refs FROM change_element WHERE seq = ?", seq))[0]!.refs);
    }
    expect(refs).toEqual([JSON.stringify({ media: [logo] }), null, null]);
  });
});

describe("export and import", () => {
  /** A banner with two images, one of them also with text. */
  async function source(): Promise<{ body: Json; logo: number; photo: number }> {
    const channel = await addChannel();
    const [logo, photo] = [await image(channel, "logo"), await image(channel, "foto")];
    await newBanner(channel, settingsWith({ media_id: logo }, { media_id: photo, text: "Foto" }, { text: "Hallo" }, { media_id: logo }));
    return { body: await exportOf(channel), logo, photo };
  }
  /** A channel in which these images have other ids than in the source. */
  async function target(...names: string[]): Promise<{ channel: Channel; ids: Json }> {
    const channel = await addChannel();
    const ids: Json = {};
    for (const name of ["fremd-a", "fremd-b", ...names]) ids[name] = await image(channel, name);
    return { channel, ids };
  }
  const confirmed = async (channel: Channel, body: Json, query: string): Promise<{ status: number; body: Json }> => {
    const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/import?${query}`, { method: "POST",
      body: JSON.stringify(body), headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN!}`, origin: "https://alertwerk.test",
        "content-type": "application/json" } }), testEnv);
    return { status: response.status, body: await response.json() };
  };

  it("make the same widget with the ids of the other channel", async () => {
    const { body, logo, photo } = await source();
    expect(body.version).toBe(2);
    const { channel, ids } = await target("foto", "logo");
    // The ids of the source are other images here.
    expect([ids["fremd-a"], ids["fremd-b"]]).toEqual([logo, photo]);
    const result = await importInto(channel, body);
    expect(result, JSON.stringify(result.body)).toMatchObject({ status: 200, body: { missing_media: [] } });
    expect(await settingsOf(channel)).toEqual([settingsWith({ media_id: ids.logo }, { media_id: ids.foto, text: "Foto" },
      { text: "Hallo" }, { media_id: ids.logo })]);
  });

  it("ask about a missing image, and only then go on without it", async () => {
    const { body, logo, photo } = await source();
    const { channel } = await target();
    const before = [await stored(channel), await lastSeq(channel)];
    const missing_media = [{ id: logo, name: "logo", kind: "image", bytes: expect.any(Number) },
      { id: photo, name: "foto", kind: "image", bytes: expect.any(Number) }];
    expect(await importInto(channel, body)).toMatchObject({ status: 409, body: { error: "missing_references", missing_media } });
    // Only one of the two was confirmed.
    expect(await confirmed(channel, body, `allow_missing=1&missing_media=${String(logo)}&missing_webhooks=`))
      .toMatchObject({ status: 409, body: { error: "missing_references", missing_media } });
    expect([await stored(channel), await lastSeq(channel)]).toEqual(before);

    expect(await confirmed(channel, body, `allow_missing=1&missing_media=${String(logo)},${String(photo)}&missing_webhooks=`))
      .toMatchObject({ status: 200, body: { missing_media, imported: { widgets: 1 } } });
    // Without its image an item is only there for its text.
    expect(await itemsOf(channel)).toEqual([[null, "Foto"], [null, "Hallo"]]);
  });

  it("keep a widget that loses all its items, and it can still be saved", async () => {
    const { body, logo } = await source();
    (body.widgets as Json[])[0]!.settings = settingsWith({ media_id: logo }, { media_id: logo, text: "  \n" });
    const { channel } = await target();
    expect((await confirmed(channel, body, "allow_missing=1")).status).toBe(200);
    expect(await settingsOf(channel)).toEqual([settingsWith()]);
    const [widget] = await widgets(channel);
    await changeWidget(channel, widget!, { settings: widget!.settings });
  });

  it("take an id that the file does not explain as missing, also if the channel has it", async () => {
    const { channel, ids } = await target("logo");
    const body = { ...await exportOf(channel), media: [], widgets: [exported({ kind: "text_image",
      settings: settingsWith({ media_id: ids.logo, text: "Hallo" }) })] };
    expect(await importInto(channel, body)).toMatchObject({ status: 409,
      body: { missing_media: [{ id: ids.logo, name: null, kind: null, bytes: null }] } });
    expect((await confirmed(channel, body, "allow_missing=1")).status).toBe(200);
    expect(await itemsOf(channel)).toEqual([[null, "Hallo"]]);
  });

  it("refuse a video as an image, confirmed or not, and name the item", async () => {
    const { channel, ids } = await target("logo");
    const film = await video(channel, "film");
    const body: Json = { ...await exportOf(channel), widgets: [exported({ kind: "text_image", name: "Gut", settings: settingsWith({ text: "Hallo" }) }),
      exported({ kind: "text_image", settings: settingsWith({ media_id: ids.logo }, { media_id: film, text: "Film" }) })] };
    const before = [await stored(channel), await lastSeq(channel)];
    for (const query of ["", "allow_missing=1"]) {
      expect(await confirmed(channel, body, query)).toMatchObject({ status: 400, body: { error: "validation_failed",
        fields: [{ field: "widgets[1].settings.items[1].media_id", code: "media_kind" }] } });
    }
    // The file says it is an image, but then no medium of the channel fits.
    (body.media as Json[]).find((item) => item.id === film)!.kind = "image";
    expect((await importInto(channel, body)).body).toMatchObject({ error: "missing_references", missing_media: [{ id: film }] });
    expect([await stored(channel), await lastSeq(channel)]).toEqual(before);
  });

  const broken: Array<[string, (settings: Json) => unknown, string, string]> = [
    ["an id as text", () => settingsWith({ media_id: "1", text: "Hallo" }), "items[0].media_id", "media_id"],
    ["a negative id", () => settingsWith({ media_id: -1, text: "Hallo" }), "items[0].media_id", "media_id"],
    ["items that are no list", (settings) => ({ ...settings, items: { 0: { media_id: 1 } } }), "items", "array_required"],
    ["an item that is null", (settings) => ({ ...settings, items: [null] }), "items[0]", "object_required"],
    ["more than ten items", () => settingsWith(...Array.from({ length: 11 }, () => ({ text: "x" }))), "items", "limit_reached"],
    ["an address beside the id", () => settingsWith({ media_id: 1, url: "https://fremd.test/bild.png" }), "items[0].url", "unknown"]
  ];
  it.each(broken)("refuse %s, also if missing images are confirmed", async (_what, damage, field, code) => {
    const { channel } = await target();
    const before = await stored(channel);
    const body = { ...await exportOf(channel), widgets: [exported({ kind: "text_image", settings: damage(settingsWith()) })] };
    const result = await confirmed(channel, body, "allow_missing=1");
    expect(result).toMatchObject({ status: 400, body: { error: "validation_failed" } });
    expect(result.body.fields).toContainEqual({ field: `widgets[0].settings.${field}`, code });
    expect(await stored(channel)).toEqual(before);
  });
});

describe("a deleted widget", () => {
  it("brings its images back from the trash, each only once", async () => {
    const channel = await addChannel();
    const [logo, photo] = [await image(channel, "logo"), await image(channel, "foto")];
    const settings = settingsWith({ media_id: logo }, { media_id: photo, text: "Foto" }, { media_id: logo });
    const widget = await newBanner(channel, settings);
    const seq = await remove(channel, "/widgets", widget);
    for (const id of [logo, photo]) await trash(channel, id);

    const { steps, plan } = await planned(channel, { seqs: [seq] });
    expect(steps.map((item) => [item.kind, item.key])).toEqual([["media", String(logo)], ["media", String(photo)], ["widget", widget.record_id]]);
    expect(plan.elements).toMatchObject([{ kind: "widget", status: "full", issues: [] },
      { kind: "media", key: String(logo), required: true }, { kind: "media", key: String(photo), required: true }]);
    await restore(channel, [seq]);
    expect(await settingsOf(channel)).toEqual([settings]);
    for (const id of [logo, photo]) expect(await inTrash(channel, id)).toBe(false);
    expect(await usedBy(channel, logo)).toMatchObject([{ kind: "widget", name: "Banner" }]);
  });

  it("shares an image from the trash with an alert that comes back too", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const document = documentWith(logo);
    const layer = (document.layers as Json[])[0]!;
    delete layer.audio;
    delete layer.loop;
    const alert = await call(channel, "POST", "/alerts", { name: "Tanz", expected_revision: 0,
      doc: { ...document, layers: [{ ...layer, type: "image" }] } });
    const seqs = [await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: logo }))),
      await remove(channel, "/alerts", alert)];
    await trash(channel, logo);
    expect((await restore(channel, seqs)).elements).toMatchObject([{ kind: "alert", status: "full" }, { kind: "widget", status: "full" },
      { kind: "media", key: String(logo), required: true }]);
    expect((await usedBy(channel, logo)).map((use) => use.kind)).toEqual(["alert", "widget"]);
  });

  it("comes back without an image that is gone for good, which is named once", async () => {
    const channel = await addChannel();
    const [lost, trashed, kept] = [await image(channel, "weg"), await image(channel, "alt"), await image(channel, "da")];
    const widget = await newBanner(channel, settingsWith({ media_id: lost }, { media_id: lost, text: "Text" }, { media_id: trashed },
      { media_id: kept }));
    const seq = await remove(channel, "/widgets", widget);
    await purge(channel, lost);
    await trash(channel, trashed);
    const plan = await restore(channel, [seq]);
    expect(element(plan, widget.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "media_missing", name: "weg" }] });
    expect(await itemsOf(channel)).toEqual([[null, "Text"], [trashed, ""], [kept, ""]]);
  });

  it("comes back without items if nothing else is left", async () => {
    const channel = await addChannel();
    const lost = await image(channel, "weg");
    const seq = await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: lost })));
    await purge(channel, lost);
    await restore(channel, [seq]);
    expect(await settingsOf(channel)).toEqual([settingsWith()]);
  });

  it("leaves an image in the trash that was taken out of the selection", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const seqs = [await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: logo, text: "Text" }))),
      await trash(channel, logo)];
    const plan = await restore(channel, seqs, { exclude: [{ seq: seqs[1], kind: "media", key: String(logo) }] });
    expect(plan.elements).toMatchObject([{ kind: "widget", status: "limited", issues: [{ code: "media_missing", name: "logo" }] }]);
    expect(await itemsOf(channel)).toEqual([[null, "Text"]]);
    expect(await inTrash(channel, logo)).toBe(true);
  });

  it("does not fetch an image if it cannot come back itself", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const seq = await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: logo })));
    await trash(channel, logo);
    await sql(channel, "UPDATE change_element SET before = json_set(before, '$.name', '') WHERE seq = ?", seq);
    expect((await check(channel, [seq])).elements).toMatchObject([{ kind: "widget", status: "impossible", issues: [{ code: "old_format" }] }]);
  });

  it("is planned anew if its image is deleted between check and restore", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const seq = await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: logo })));
    const { plan_id } = await check(channel, [seq]);
    await trash(channel, logo);
    const response = await send(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
    expect([response.status, await response.json()]).toMatchObject([409, { error: "plan_changed" }]);
    expect(await widgets(channel)).toEqual([]);
  });

  it("comes back from an entry that names no media", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const seq = await remove(channel, "/widgets", await newBanner(channel, settingsWith({ media_id: logo })));
    await sql(channel, "UPDATE change_element SET refs = NULL WHERE seq = ?", seq);
    await trash(channel, logo);
    await restore(channel, [seq]);
    expect(await itemsOf(channel)).toEqual([[logo, ""]]);
    expect(await inTrash(channel, logo)).toBe(false);
  });
});

it("a change that is taken back brings the image to the pages that show the widget, with one message", async () => {
  const channel = await addChannel();
  const logo = await image(channel, "logo");
  const widget = await newBanner(channel, settingsWith({ media_id: logo }));
  await show(channel, widget);
  await changeWidget(channel, widget, { settings: settingsWith({ text: "Hallo" }) });
  const seq = await lastSeq(channel);
  await trash(channel, logo);
  const news = await openPage(channel);
  await restore(channel, [seq]);
  const messages = await news();
  expect(messages).toMatchObject([{ t: "widgets", items: [{ id: widget.id, settings: { items: [{ media_id: logo }] } }] }]);
  expect(messages[0]!.items[0].data.media[logo]).toContain(encodeURIComponent("c/fixture/media/logo"));
});

describe("a replaced file", () => {
  const replace = async (channel: Channel, id: number): Promise<Json> => {
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media/${String(id)}/file`, { method: "POST",
      body: PNG.slice(), headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "image/png",
        "content-length": String(PNG.byteLength), "x-aw-name": "neu" } }), testEnv);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  };

  it("reaches every page that shows it with an address that delivers it, at once and once", async () => {
    const channel = await addChannel();
    const [logo, other] = [await image(channel, "logo"), await image(channel, "zweites")];
    const widget = await newBanner(channel, settingsWith({ media_id: logo }, { media_id: other }));
    const pages = [await openPage(channel), await openPage(channel)];
    await show(channel, widget);
    const [before] = await pages[0]!();
    await pages[1]!();
    const { url, used_by } = await replace(channel, logo);
    expect(used_by).toEqual([{ kind: "widget", id: widget.id, name: "Banner" }]);
    for (const news of pages) {
      const messages = await news();
      expect(messages).toHaveLength(1);
      const { [logo]: address, ...others } = messages[0]!.items[0].data.media as Json;
      expect(address).toMatch(new RegExp(`^${String(url).replaceAll(".", "\\.")}\\?t=`, "u"));
      expect({ ...messages[0]!.items[0], data: null }).toEqual({ ...before!.items[0], data: null });
      expect(others).toEqual({ [other]: before!.items[0].data.media[other] });
      const file = await handleRequest(new Request(`https://alertwerk.test${String(address)}`), testEnv);
      expect([file.status, new Uint8Array(await file.arrayBuffer())]).toEqual([200, PNG]);
    }
  });

  it("says nothing to the pages if no shown widget has it, nor does another name", async () => {
    const channel = await addChannel();
    const [logo, other, unused] = [await image(channel, "logo"), await image(channel, "zweites"), await image(channel, "frei")];
    await newBanner(channel, settingsWith({ media_id: other }), "Verborgen");
    await show(channel, await newBanner(channel, settingsWith({ media_id: logo })));
    const news = await openPage(channel);
    await replace(channel, other);
    await replace(channel, unused);
    await call(channel, "PATCH", `/media/${String(logo)}`, { name: "Umbenannt" });
    expect(await news()).toEqual([]);
  });
});
