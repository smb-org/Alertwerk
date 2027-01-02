import { describe, expect, it } from "vitest";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { WIDGET_LIMIT } from "../../src/shared/widgets";
import { call, identity, lastSeq, manageChannels, send, sql, addChannel, type Channel, type Json } from "./restore-fixtures";
import { addPlace, changeWidget, newWidget, show, stored, widgets, withoutReconciliation } from "./widget-fixtures";

// `copy_of` in `POST /widgets`: a widget of its own with the content of another one, as the sender saw it.

manageChannels();
withoutReconciliation();

const ADDRESS = "https://widget.example/alerts?token=geheim";
const SAME_HOST = "https://widget.example/alerts?token=anders";

const post = async (channel: Channel, body: Json): Promise<{ status: number; body: Json }> => {
  const response = await send(channel, "POST", "/widgets", body);
  return { status: response.status, body: await response.json() };
};
const invalid = (field: string, code: string): unknown => ({ status: 400, body: { error: "validation_failed", fields: [{ field, code }] } });
const banner = (channel: Channel, name = "Banner", text = "Hallo", media: number | null = null): Promise<Json> =>
  call(channel, "POST", "/widgets", { kind: "text_image", name,
    settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text, media_id: media }] } });
const page = (channel: Channel, address: string | undefined = ADDRESS): Promise<Json> =>
  call(channel, "POST", "/widgets", { kind: "web_page", name: "Seite", settings: { w: 640, h: 360 }, ...(address ? { address } : {}) });
const addresses = async (channel: Channel): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT value FROM kv WHERE key = 'widget_addresses'"))[0]?.value as string ?? "{}") as Json;
/** All a copy could write. */
const everything = async (channel: Channel): Promise<unknown> => [await stored(channel), await sql(channel, "SELECT * FROM kv ORDER BY key"),
  await sql(channel, "SELECT * FROM change_entry"), await sql(channel, "SELECT * FROM change_element")];
const expected = ({ content_print, address_revision }: Json): Json =>
  ({ expected_content_print: content_print, expected_address_revision: address_revision });

describe("Kopie eines Widgets", () => {
  it("hat Art und Einstellungen, aber eigene Kennung, keinen Platz und keinen Lauf", async () => {
    const channel = await addChannel();
    const original = await banner(channel);
    await addPlace(channel, original, "main");
    await show(channel, original);
    const before = (await widgets(channel))[0]!;
    const seq = await lastSeq(channel);
    const copy = await post(channel, { name: " Banner (Kopie) ", copy_of: original.record_id, ...expected(original) });
    expect(copy).toMatchObject({ status: 201, body: { kind: "text_image", name: "Banner (Kopie)", settings: original.settings, places: [],
      shown_in: [], live: null, address_host: null, address_revision: null } });
    expect(copy.body.record_id).not.toBe(original.record_id);
    expect(await widgets(channel)).toEqual([before, copy.body]);
    expect(await sql(channel, `SELECT entry.action, element.element_kind, element.element_key, element.summary FROM change_entry AS entry
      JOIN change_element AS element ON element.seq = entry.seq WHERE entry.seq > ?`, seq))
      .toEqual([{ action: "create", element_kind: "widget", element_key: copy.body.record_id, summary: "{}" }]);
    // Both go their own way from here.
    await changeWidget(channel, copy.body, { settings: { ...defaultTextImageSettings() } });
    expect((await widgets(channel))[0]!.settings).toEqual(original.settings);
  });

  it("einer Kopie geht, ohne Erwartung auch", async () => {
    const channel = await addChannel();
    const first = await post(channel, { name: "Zwei", copy_of: (await banner(channel, "Eins")).record_id });
    expect(await post(channel, { name: "Drei", copy_of: first.body.record_id })).toMatchObject({ status: 201,
      body: { settings: first.body.settings } });
  });

  it("nimmt die Adresse einer fremden Seite mit, ohne dass sie irgendwo steht", async () => {
    const channel = await addChannel();
    const original = await page(channel);
    const seq = await lastSeq(channel);
    const copy = await post(channel, { name: "Seite (Kopie)", copy_of: original.record_id, ...expected(original) });
    expect(copy).toMatchObject({ status: 201, body: { kind: "web_page", settings: { w: 640, h: 360 }, address_host: "widget.example",
      address_revision: copy.body.revision } });
    expect(await addresses(channel)).toEqual({ [original.record_id as string]: { address: ADDRESS, revision: original.address_revision },
      [copy.body.record_id as string]: { address: ADDRESS, revision: copy.body.revision } });
    const [element] = await sql(channel, "SELECT * FROM change_element WHERE seq > ?", seq);
    expect(JSON.parse(element!.summary as string)).toEqual({ address_host: "widget.example", address_host_before: null });
    for (const text of [JSON.stringify(copy.body), JSON.stringify(element), JSON.stringify(await call(channel, "GET", "/changes"))]) {
      expect(text).not.toContain("geheim");
    }
    // Deleting one leaves the other its address.
    await call(channel, "DELETE", `/widgets/${String(original.id)}`, identity(original));
    expect(Object.keys(await addresses(channel))).toEqual([copy.body.record_id]);
  });

  it("einer Seite ohne Adresse hat keine; eine gesperrte kommt gesperrt mit", async () => {
    const channel = await addChannel();
    const bare = await call(channel, "POST", "/widgets", { kind: "web_page", name: "Leer" });
    expect(await post(channel, { name: "Leer 2", copy_of: bare.record_id, ...expected(bare) })).toMatchObject({ status: 201,
      body: { address_host: null, address_revision: null } });
    const original = await page(channel);
    await channel.rpc.setActionEnvironmentForTest!({ TOPFI_ALLOWED_ORIGINS: "https://widget.example" });
    const copy = await post(channel, { name: "Seite 2", copy_of: original.record_id, ...expected(original) });
    expect(copy).toMatchObject({ status: 201, body: { address_host: null, address_revision: copy.body.revision } });
    expect((await addresses(channel))[copy.body.record_id as string].address).toBe(ADDRESS);
  });

  it("scheitert, wenn sich Text oder Adresse seit dem Abruf geändert haben, und legt nichts an", async () => {
    const channel = await addChannel();
    const [text, site] = [await banner(channel), await page(channel)];
    await changeWidget(channel, text, { settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Neu" }] } });
    const moved = await changeWidget(channel, site, { address: SAME_HOST });
    expect(moved.address_host).toBe(site.address_host);
    const before = await everything(channel);
    for (const [seen, now] of [[text, (await widgets(channel))[0]!], [site, moved]] as const) {
      const answer = await post(channel, { name: "Kopie", copy_of: seen.record_id, ...expected(seen) });
      expect(answer).toEqual({ status: 409, body: { error: "revision_conflict", revision: now.revision } });
    }
    // An address that came or went is a change, too.
    expect((await post(channel, { name: "Kopie", copy_of: site.record_id, expected_address_revision: null })).status).toBe(409);
    expect(await everything(channel)).toEqual(before);
    expect((await post(channel, { name: "Kopie", copy_of: site.record_id, ...expected(moved) })).status).toBe(201);
  });

  it("stört sich nicht an einem neuen Platz", async () => {
    const channel = await addChannel();
    const original = await banner(channel);
    await call(channel, "PUT", "/overlays/main/content", { widgets: [{ id: original.id, record_id: original.record_id, placed: true }] });
    expect((await post(channel, { name: "Kopie", copy_of: original.record_id, ...expected(original) })).status).toBe(201);
  });

  it("lehnt ab, was daneben steht, und ein unbekanntes Original", async () => {
    const channel = await addChannel();
    const original = await banner(channel);
    const before = await everything(channel);
    const body = { name: "Kopie", copy_of: original.record_id };
    for (const [field, value] of [["kind", "text_image"], ["settings", original.settings], ["address", ADDRESS]] as const) {
      const answer = await post(channel, { ...body, [field]: value });
      expect(answer).toEqual(invalid(field, "mutually_exclusive"));
    }
    for (const copy_of of ["gibt-es-nicht", 1, null]) expect(await post(channel, { ...body, copy_of })).toEqual(invalid("copy_of", "not_found"));
    for (const [field, value] of [["expected_content_print", 7], ["expected_address_revision", "1"]] as const) {
      expect(await post(channel, { ...body, [field]: value })).toEqual(invalid(field, "shape"));
      expect(await post(channel, { kind: "text_image", name: "Neu", [field]: value })).toEqual(invalid("copy_of", "required"));
    }
    expect(await post(channel, { ...body, name: "Banner" })).toEqual(invalid("name", "duplicate"));
    expect(await post(channel, { copy_of: original.record_id })).toEqual(invalid("name", "text"));
    expect(await everything(channel)).toEqual(before);
  });

  it("hält die Grenzen ein", async () => {
    const channel = await addChannel();
    const words = await newWidget(channel);
    expect(await post(channel, { name: "Wörter 2", copy_of: words.record_id })).toEqual({ status: 409, body: { error: "widget_kind_taken" } });
    const original = await banner(channel);
    for (let index = 2; index <= 10; index += 1) await banner(channel, `Banner ${String(index)}`);
    expect(await post(channel, { name: "Zu viel", copy_of: original.record_id })).toEqual({ status: 409, body: { error: "widget_kind_limit" } });
    const site = await page(channel);
    for (let index = (await widgets(channel)).length; index < WIDGET_LIMIT; index += 1) {
      expect((await post(channel, { name: `Seite ${String(index)}`, copy_of: site.record_id })).status).toBe(201);
    }
    expect(await post(channel, { name: "Zu viel", copy_of: site.record_id })).toEqual({ status: 409, body: { error: "widget_limit" } });
  });

  it("übernimmt auch ein Bild, das inzwischen im Papierkorb liegt", async () => {
    const channel = await addChannel();
    const image = await channel.rpc.insertMediaForTest!("image", "bild") as number;
    const original = await banner(channel, "Banner", "", image);
    // Nobody can delete a used image; an older version could.
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = 1 WHERE id = ?", image);
    expect(await post(channel, { name: "Kopie", copy_of: original.record_id, ...expected(original) })).toMatchObject({ status: 201,
      body: { settings: original.settings } });
  });

  it("lässt sich der Eintrag nicht schreiben, gibt es weder Kopie noch Adresse", async () => {
    const channel = await addChannel();
    const original = await page(channel);
    await sql(channel, "CREATE TRIGGER no_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'no'); END");
    const before = await everything(channel);
    expect(await post(channel, { name: "Kopie", copy_of: original.record_id })).toEqual({ status: 500, body: { error: "change_log_failed" } });
    expect(await everything(channel)).toEqual(before);
  });
});
