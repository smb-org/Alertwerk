import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { readElementState } from "../../src/channel/changes/state";
import { upgradeState } from "../../src/channel/changes/upgrade";
import { readOverlayLinks } from "../../src/channel/overlays/read";
import {
  createOverlay, deleteOverlay, rotateOverlayLink, updateOverlay, type OverlayStoreContext, type StoredOverlay
} from "../../src/channel/overlays/store";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { signSceneLink } from "../../src/crypto";
import { testActor } from "./actor";
import { addChannel, call, lastSeq, manageChannels, newAlert, sql, testEnv, type Channel, type Json } from "./restore-fixtures";
import { newWidget, withoutReconciliation } from "./widget-fixtures";

// What the history tells of scenes that were created, changed, deleted or got a new address.

manageChannels();
withoutReconciliation();

const SIZE = { w: 1_080, h: 1_920 };

/** Runs a function for scenes in the object, as its routes will. */
const store = <T>(channel: Channel, run: (ctx: OverlayStoreContext) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    run((instance as { widgetContext(): OverlayStoreContext }).widgetContext()));
function done<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  expect(result).toMatchObject({ ok: true });
  return result as Extract<T, { ok: true }>;
}
const add = (channel: Channel, name: string, copyOf?: string): Promise<StoredOverlay> => store(channel, (ctx) =>
  done(createOverlay(ctx, { name, ...SIZE, ...(copyOf ? { copy_of: copyOf } : {}) }, testActor, Date.now())).overlay);
const identity = ({ key, revision }: StoredOverlay) => ({ expected_revision: revision, expected_record_id: key });
const update = (channel: Channel, overlay: StoredOverlay, patch: Json): Promise<StoredOverlay> => store(channel, (ctx) =>
  done(updateOverlay(ctx, overlay.key, { ...patch, ...identity(overlay) }, testActor, Date.now())).overlay);
const removeScene = async (channel: Channel, overlay: StoredOverlay): Promise<number> => {
  await store(channel, (ctx) => done(deleteOverlay(ctx, overlay.key, identity(overlay), testActor, Date.now())));
  return lastSeq(channel);
};
const changes = (channel: Channel, query = ""): Promise<Json> => call(channel, "GET", `/changes${query}`);
const detail = async (channel: Channel, seq: number): Promise<Json[]> =>
  (await call(channel, "GET", `/changes/${String(seq)}`)).elements as Json[];

describe("Szenen im Verlauf", () => {
  it("Liste und Detail kennen den Stand vor und nach jeder Änderung", async () => {
    const channel = await addChannel();
    const created = await add(channel, "IRL");
    const creation = await lastSeq(channel);
    const row = { record_id: created.key, name: "IRL", ...SIZE, revision: 1 };
    // Nothing came after it, so this is compared with the scene of today.
    expect(await detail(channel, creation)).toMatchObject([{ kind: "overlay", before: null, after: row, available: true }]);
    const renamed = await update(channel, created, { name: "Unterwegs", w: 720 });
    const change = await lastSeq(channel);
    expect(await detail(channel, creation)).toMatchObject([{ after: row, available: true }]);
    expect(await detail(channel, change)).toMatchObject([{ name: "IRL", summary: { fields: ["name", "w"], name: "Unterwegs" },
      before: row, after: { ...row, name: "Unterwegs", w: 720, revision: 2 }, available: true }]);
    const deletion = await removeScene(channel, renamed);
    expect(await detail(channel, deletion)).toMatchObject([{ before: { name: "Unterwegs" }, after: null, available: true }]);
    expect((await changes(channel, "?kind=overlay")).entries.map((entry: Json) => [entry.seq, entry.action]))
      .toEqual([[deletion, "delete"], [change, "update"], [creation, "create"]]);
  });

  it("der Name der ersten Szene ist einer von ihnen, ihre Größe nicht", async () => {
    const channel = await addChannel();
    await store(channel, (ctx) => done(updateOverlay(ctx, "main", { name: "Stream", expected_revision: null, expected_record_id: null },
      testActor, Date.now())));
    const seq = await lastSeq(channel);
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 },
      expected_revision: (await call(channel, "GET", "/config")).revision });
    expect(await detail(channel, seq)).toMatchObject([{ kind: "overlay", key: "main", available: true,
      before: { record_id: "main", name: "Hauptszene" }, after: { record_id: "main", name: "Stream" } }]);
    expect((await changes(channel)).deleted_count).toBe(0);
  });

  it("„gelöscht“ findet eine gelöschte Szene", async () => {
    const channel = await addChannel();
    const [irl, gaming] = [await add(channel, "IRL"), await add(channel, "Gaming")];
    expect(await changes(channel, "?deleted=1")).toMatchObject({ entries: [], deleted_count: 0 });
    const seq = await removeScene(channel, irl);
    for (const query of ["?deleted=1", "?deleted=1&kind=overlay"]) {
      expect(await changes(channel, query)).toMatchObject({ entries: [{ seq, elements: [{ kind: "overlay", key: irl.key, name: "IRL" }] }],
        deleted_count: 1 });
    }
    expect((await changes(channel, "?deleted=1&kind=widget")).entries).toEqual([]);
    await store(channel, (ctx) => done(rotateOverlayLink(ctx, gaming.key, testActor, Date.now())));
    expect((await changes(channel)).deleted_count).toBe(1);
  });

  it("eine Kopie nennt jeden Alert und jedes Widget, und beide gelten nicht als seitdem geändert", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const widget = await newWidget(channel);
    const { key } = await add(channel, "Kopie", "main");
    const copy = await lastSeq(channel);
    const elements = await detail(channel, copy);
    expect(elements[0]).toMatchObject({ kind: "overlay", key, before: null, after: { name: "Kopie" } });
    expect(elements.find((item) => item.key === alert.record_id)).toMatchObject({ kind: "alert", summary: { fields: ["places"] },
      before: { places: [], revision: alert.revision }, after: { places: [[key, 0, 0, 100, 1]], revision: alert.revision }, available: true });
    expect(elements.find((item) => item.key === widget.record_id)).toMatchObject({ kind: "widget", summary: { fields: ["places"] },
      after: { places: expect.arrayContaining([[key, widget.place.x, widget.place.y, widget.place.sw]]), revision: widget.revision },
      available: true });
    // Every alert of a new channel is on in the first scene.
    expect(elements.filter((item) => item.kind === "alert")).toHaveLength(
      (await sql(channel, "SELECT COUNT(*) AS count FROM alert"))[0]!.count as number);

    // The scene goes, its places stay: whatever was recorded of the others is still what there is today.
    await removeScene(channel, (await store(channel, (ctx) => ({ ...ctx.sql.exec("SELECT revision FROM overlay").one(), key }))) as StoredOverlay);
    expect((await detail(channel, copy)).every((item) => item.available)).toBe(true);
  });

  it("kein Eintrag enthält eine Kennung oder Adresse", async () => {
    const channel = await addChannel();
    await newAlert(channel, "Tanz");
    await newWidget(channel);
    const secrets = new Set<string>();
    const remember = async (): Promise<void> => {
      for (const { linkId } of await store(channel, (ctx) => readOverlayLinks(ctx))) secrets.add(linkId);
    };
    const irl = await add(channel, "IRL", "main");
    await remember();
    const renamed = await update(channel, irl, { name: "Unterwegs", h: 800 });
    await store(channel, (ctx) => done(rotateOverlayLink(ctx, irl.key, testActor, Date.now())));
    await remember();
    await add(channel, "Kopie", irl.key);
    await remember();
    await removeScene(channel, renamed);
    expect(secrets.size).toBe(3);
    const text = JSON.stringify([await sql(channel, "SELECT * FROM change_entry"), await sql(channel, "SELECT * FROM change_element"),
      await changes(channel), await Promise.all((await changes(channel)).entries.map((entry: Json) => detail(channel, entry.seq as number)))]);
    expect(text).toContain("Unterwegs");
    expect(text).not.toContain("link_id");
    for (const linkId of secrets) {
      expect(text).not.toContain(linkId);
      expect(text).not.toContain((await signSceneLink(testEnv.LINK_KEY!, channel.id, linkId)).split(".").at(-1));
    }
  });

  it("ein Stand hat weder Kennung noch Vorgabe, die der Abdruck übersieht", async () => {
    const channel = await addChannel();
    const irl = await add(channel, "IRL");
    const read = () => store(channel, (ctx) => readElementState(ctx, "overlay", irl.key)!);
    const { row, print, name, refs } = await read();
    expect({ row, name, refs }).toEqual({ name: "IRL", refs: null,
      row: { id: 1, record_id: irl.key, name: "IRL", ...SIZE, revision: 1, updated_at: expect.any(Number) } });
    await sql(channel, "UPDATE overlay SET link_id = 'neu', revision = 5, updated_at = 1");
    expect((await read()).print).toBe(print);
    const seen = new Set([print]);
    for (const change of ["name = 'Neu'", "w = 300", "h = 300"]) {
      await sql(channel, `UPDATE overlay SET ${change}`);
      seen.add((await read()).print);
    }
    expect(seen.size).toBe(4);
    expect(await store(channel, (ctx) => readElementState(ctx, "overlay", "unbekannt"))).toBeNull();
  });
});

describe("Gespeicherte Stände von Szenen", () => {
  it("sind lesbar, mit und ohne Größe je nach Szene", () => {
    const upgrade = (row: Json) => upgradeState("overlay", JSON.stringify(row), SCHEMA_VERSION);
    const row = { id: 1, record_id: "irl", name: "IRL", ...SIZE, revision: 1, updated_at: 1 };
    const main = { record_id: "main", name: "Stream" };
    for (const good of [row, main]) expect(upgrade(good)).toEqual({ ok: true, state: good });
    for (const bad of [{}, { ...row, w: "800" }, { ...row, name: null }, { ...main, record_id: "irl" }, { record_id: "main" }]) {
      expect(upgrade(bad), JSON.stringify(bad)).toEqual({ ok: false, reason: "corrupt" });
    }
  });
});
