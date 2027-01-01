import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { trimDueChanges } from "../../src/channel/changes/cleanup";
import { readElementState } from "../../src/channel/changes/state";
import { upgradeState } from "../../src/channel/changes/upgrade";
import { readOverlayLinks } from "../../src/channel/overlays/read";
import {
  createOverlay, deleteOverlay, listOverlays, rotateOverlayLink, updateOverlay, type OverlayStoreContext, type StoredOverlay
} from "../../src/channel/overlays/store";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { signLink, signSceneLink } from "../../src/crypto";
import { topfiScenePlacement } from "../../src/stage";
import { SCENE_RULE_TYPES } from "../../src/shared/overlays";
import { testActor } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { openPage, placeAlert, type OverlayPage } from "./overlays-fixtures";
import {
  addChannel, addManager, call, check, codes, element, identity as identityOf, insertElement, insertEntry, lastSeq, manageChannels,
  newAlert, planned, remove, send, sockets, sql, step, testEnv, type Channel, type Json, type Person
} from "./restore-fixtures";
import { addPlace, changeWidget, exportOf, importInto, newWidget, show, withoutReconciliation } from "./widget-fixtures";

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
const stored = (channel: Channel, key: string): Promise<StoredOverlay> => store(channel, (ctx) =>
  listOverlays(ctx).find((overlay) => overlay.key === key)!);
/** A new size is saved as content of the scene, a new name by itself, each with its own entry: the size first. */
async function update(channel: Channel, overlay: StoredOverlay, { name, w, h }: { name?: string; w?: number; h?: number }):
Promise<StoredOverlay> {
  if (w !== undefined || h !== undefined) {
    await call(channel, "PUT", `/overlays/${overlay.key}/content`,
      { size: { from: { w: overlay.w, h: overlay.h }, to: { w: w ?? overlay.w, h: h ?? overlay.h } } });
  }
  if (name !== undefined) {
    const current = await stored(channel, overlay.key);
    await store(channel, (ctx) => done(updateOverlay(ctx, overlay.key, { name, ...identity(current) }, testActor, Date.now())));
  }
  return stored(channel, overlay.key);
}
const removeScene = async (channel: Channel, overlay: StoredOverlay): Promise<number> => {
  await store(channel, (ctx) => done(deleteOverlay(ctx, overlay.key, identity(overlay), testActor, Date.now())));
  return lastSeq(channel);
};
const changes = (channel: Channel, query = ""): Promise<Json> => call(channel, "GET", `/changes${query}`);
const detail = async (channel: Channel, seq: number): Promise<Json[]> =>
  (await call(channel, "GET", `/changes/${String(seq)}`)).elements as Json[];

describe("Szenen im Verlauf", () => {
  it("accepts every event type offered for a scene rule", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    for (const [index, eventType] of SCENE_RULE_TYPES.entries()) {
      const response = await send(channel, "PUT", "/overlays/main/content", { rules: [{ record_id: crypto.randomUUID().toLowerCase(),
        event_type: eventType, name: `Szenenregel ${String(index)}`, alert: { id: alert.id, record_id: alert.record_id } }] });
      expect(response.status, eventType).toBe(204);
    }
  });

  it("Liste und Detail kennen den Stand vor und nach jeder Änderung", async () => {
    const channel = await addChannel();
    const created = await add(channel, "IRL");
    const creation = await lastSeq(channel);
    const row = { record_id: created.key, name: "IRL", ...SIZE, revision: 1 };
    // Nothing came after it, so this is compared with the scene of today.
    expect(await detail(channel, creation)).toMatchObject([{ kind: "overlay", before: null, after: row, available: true }]);
    const resized = await update(channel, created, { w: 720 });
    const resizing = await lastSeq(channel);
    const renamed = await update(channel, resized, { name: "Unterwegs" });
    const change = await lastSeq(channel);
    expect(await detail(channel, creation)).toMatchObject([{ after: row, available: true }]);
    expect(await detail(channel, resizing)).toMatchObject([{ name: "IRL", summary: { fields: ["w"] },
      before: row, after: { ...row, w: 720, revision: 2 }, available: true }]);
    expect(await detail(channel, change)).toMatchObject([{ name: "IRL", summary: { fields: ["name"], name: "Unterwegs" },
      before: { ...row, w: 720, revision: 2 }, after: { ...row, name: "Unterwegs", w: 720, revision: 3 }, available: true }]);
    const deletion = await removeScene(channel, renamed);
    expect(await detail(channel, deletion)).toMatchObject([{ before: { name: "Unterwegs" }, after: null, available: true }]);
    expect((await changes(channel, "?kind=overlay")).entries.map((entry: Json) => [entry.seq, entry.action]))
      .toEqual([[deletion, "delete"], [change, "update"], [resizing, "update"], [creation, "create"]]);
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
      before: { places: [["main", null, null, null, 1]], revision: alert.revision },
      after: { places: [[key, 0, 0, 100, 1], ["main", null, null, null, 1]], revision: alert.revision }, available: true });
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

  it("eine große Kopie nennt in der Liste die Szene zuerst und hat keinen Rückweg", async () => {
    const channel = await addChannel();
    for (const name of ["Eins", "Zwei", "Drei", "Vier", "Fünf", "Sechs"]) await newAlert(channel, name);
    const { key } = await add(channel, "Kopie", "main");
    const [entry] = (await changes(channel)).entries as Json[];
    expect(entry).toMatchObject({ action: "create", restorable: false });
    expect(entry!.element_count).toBeGreaterThan(5);
    expect(entry!.elements).toHaveLength(5);
    expect(entry!.elements[0]).toMatchObject({ kind: "overlay", key, name: "Kopie" });
    expect((await detail(channel, entry!.seq as number))[0]).toMatchObject({ kind: "overlay", key });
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

const restore = async (channel: Channel, seqs: number[], more: Json = {}, by: Person = channel): Promise<Json> => {
  const { plan_id } = await call(channel, "POST", "/changes/restore/plan", { seqs, ...more }, by);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id }, by);
};
const refused = async (channel: Channel, seqs: number[]): Promise<unknown> => {
  const { plan_id } = await check(channel, seqs);
  const response = await send(channel, "POST", "/changes/restore", { seqs, plan_id });
  return [response.status, await response.json()];
};
const scenes = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM overlay ORDER BY id");
const sceneOf = async (channel: Channel, key: string): Promise<Json | undefined> => (await scenes(channel)).find((row) => row.record_id === key);
const alertPlaces = (channel: Channel, alert: Json): Promise<Json[]> =>
  sql(channel, 'SELECT overlay, x, "on" FROM overlay_alert WHERE alert_record_id = ? ORDER BY overlay', alert.record_id as string);
const widgetPlaces = async (channel: Channel, widget: Json): Promise<string[]> =>
  (await sql(channel, "SELECT overlay FROM widget_place WHERE widget_id = ? ORDER BY overlay", widget.id as number)).map((row) => row.overlay as string);
const kvOf = async (channel: Channel, key: string): Promise<Json | null> =>
  JSON.parse(((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? "null") as string) as Json | null;
const renameMain = (channel: Channel, name: string): Promise<number> => store(channel, (ctx) =>
  done(updateOverlay(ctx, "main", { name, expected_revision: null, expected_record_id: null }, testActor, Date.now()))).then(() => lastSeq(channel));
const renameAlert = async (channel: Channel, alert: Json, name: string): Promise<number> => {
  const [row] = await sql(channel, "SELECT * FROM alert WHERE record_id = ?", alert.record_id as string);
  await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: alert.doc, ...identityOf(row!) });
  return lastSeq(channel);
};

describe("Szenen zurückholen", () => {
  it("eine gelöschte Szene bekommt eine neue Adresse, und ihre Plätze gelten wieder", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const widget = await newWidget(channel);
    const irl = await add(channel, "IRL", "main");
    const revision = Number((await kvOf(channel, "revision_high_water")) ?? 0);
    const places = await alertPlaces(channel, alert);
    const seq = await removeScene(channel, irl);
    expect((await changes(channel)).entries[0]).toMatchObject({ seq, restorable: true });

    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 1, limited: 0, impossible: 0 } });
    const internal = step(await planned(channel, { seqs: [seq] }), irl.key);
    expect(internal).toEqual({ kind: "overlay", op: "insert", id: 1, key: irl.key, source_seq: seq, name: "IRL", size: SIZE });
    expect(await restore(channel, [seq])).toMatchObject({ restored: 1 });

    const row = (await sceneOf(channel, irl.key))!;
    expect(row).toMatchObject({ id: 1, name: "IRL", ...SIZE });
    expect(row.link_id).toMatch(/^[0-9a-f]{32}$/u);
    expect(row.link_id).not.toBe(irl.linkId);
    expect(row.revision).toBeGreaterThan(Math.max(revision, irl.revision!));
    expect(await alertPlaces(channel, alert)).toEqual(places);
    expect(await widgetPlaces(channel, widget)).toEqual([irl.key, "main"].sort());
    expect(await detail(channel, await lastSeq(channel))).toMatchObject([{ kind: "overlay", key: irl.key, before: null, after: { name: "IRL", ...SIZE } }]);

    // The old address stays dead, the new one opens the scene at once.
    const open = async (linkId: string): Promise<number> => (await env.CHANNEL.getByName(channel.id).fetch(new Request(
      "https://alertwerk.test/ws?r=overlay", { headers: { upgrade: "websocket",
        "sec-websocket-protocol": `alertwerk.v1, tok.${await signSceneLink(testEnv.LINK_KEY!, channel.id, linkId)}` } }))).status;
    expect(await open(irl.linkId!)).not.toBe(101);
    expect(await open(row.link_id as string)).toBe(101);
    const text = JSON.stringify([plan, internal, await sql(channel, "SELECT * FROM change_element"), await changes(channel)]);
    for (const linkId of [irl.linkId!, row.link_id as string]) expect(text).not.toContain(linkId);
    expect(text).not.toContain("link_id");
  });

  it("danach kennt der Kanal ihren Medien-Token und plant den nächsten Alarm", async () => {
    const channel = await addChannel();
    const seq = await removeScene(channel, await add(channel, "IRL"));
    const order: string[] = [];
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as Record<"refreshOverlayTokens" | "nextWake", () => Promise<void>>;
      for (const name of ["refreshOverlayTokens", "nextWake"] as const) {
        const original = object[name].bind(object);
        vi.spyOn(object, name).mockImplementation(async () => { order.push(name); await original(); });
      }
    });
    await restore(channel, [seq]);
    expect(order.slice(-2)).toEqual(["refreshOverlayTokens", "nextWake"]);
  });

  it("ist ihr Name vergeben, auch an die erste Szene, bekommt sie einen neuen", async () => {
    const channel = await addChannel();
    const seqs = [];
    for (const name of ["IRL", "Stream", "x".repeat(40)]) seqs.push(await removeScene(channel, await add(channel, name)));
    await add(channel, "IRL");
    await add(channel, "x".repeat(40));
    await renameMain(channel, "Stream");
    const plan = await check(channel, seqs);
    expect(plan).toMatchObject({ applicable: true, counts: { limited: 3 } });
    expect((plan.elements as Json[]).map(codes)).toEqual([["name_taken"], ["name_taken"], ["name_taken"]]);
    await restore(channel, seqs);
    const names = (await scenes(channel)).map((row) => row.name as string);
    expect(names).toEqual(expect.arrayContaining(["IRL", "IRL wiederhergestellt", "Stream wiederhergestellt"]));
    expect(names).toHaveLength(5);
    expect(Math.max(...names.map((name) => name.length))).toBe(40);
  });

  it("bei 20 Szenen ist kein Platz mehr, die erste zählt mit", async () => {
    const channel = await addChannel();
    const seqs = [await removeScene(channel, await add(channel, "Eins")), await removeScene(channel, await add(channel, "Zwei"))];
    for (let index = 0; index < 18; index += 1) await add(channel, `Szene ${String(index)}`);
    const both = await check(channel, seqs);
    expect(both).toMatchObject({ applicable: false, counts: { full: 1, impossible: 1 } });
    expect((both.elements as Json[]).flatMap((item) => item.issues as Json[])).toEqual([{ code: "limit_reached", free: 1 }]);
    await restore(channel, [seqs[0]!]);
    expect((await check(channel, [seqs[1]!])).elements[0]).toMatchObject({ status: "impossible", issues: [{ code: "limit_reached", free: 0 }] });
  });

  it("eine geänderte Szene bekommt Name und Größe zurück und behält ihre Adresse", async () => {
    const channel = await addChannel();
    const irl = await add(channel, "IRL");
    const resized = await update(channel, irl, { w: 720 });
    const resizing = await lastSeq(channel);
    const renamed = await update(channel, resized, { name: "Unterwegs" });
    const seqs = [resizing, await lastSeq(channel)];
    expect((await check(channel, seqs)).elements[0]).not.toHaveProperty("overwrites");
    await update(channel, renamed, { h: 900 });
    expect((await check(channel, seqs)).elements[0]).toMatchObject({ status: "full", overwrites: { actor: { kind: "user" } } });
    const { seq: undone } = await restore(channel, seqs);
    expect(await sceneOf(channel, irl.key)).toMatchObject({ name: "IRL", ...SIZE, link_id: irl.linkId, revision: 5 });
    // The restore itself can be taken back.
    await restore(channel, [undone as number]);
    expect(await sceneOf(channel, irl.key)).toMatchObject({ name: "Unterwegs", w: 720, h: 900, link_id: irl.linkId });
  });

  it("zwei Szenen können ihre Namen zurücktauschen", async () => {
    const channel = await addChannel();
    const [a, b] = [await add(channel, "A"), await add(channel, "B")];
    const seqs = [];
    for (const [scene, name] of [[a, "C"], [b, "A"]] as const) {
      await update(channel, scene, { name });
      seqs.push(await lastSeq(channel));
    }
    await restore(channel, seqs);
    expect((await scenes(channel)).map((row) => row.name)).toEqual(["A", "B"]);
    expect((await detail(channel, await lastSeq(channel))).map((item) => [item.before.name, item.after.name]).sort()).toEqual([["A", "B"], ["C", "A"]]);
  });

  it("von der ersten Szene kommt nur der Name zurück", async () => {
    const channel = await addChannel();
    const seq = await renameMain(channel, "Stream");
    const config = await kvOf(channel, "config");
    expect(step(await planned(channel, { seqs: [seq] }), "main")).toMatchObject({ op: "update", id: null, name: "Hauptszene", size: null });
    await restore(channel, [seq]);
    expect((await sql(channel, "SELECT value FROM kv WHERE key = 'overlay_main_name'"))[0]!.value).toBe("Hauptszene");
    expect(await kvOf(channel, "config")).toEqual(config);
    expect(await scenes(channel)).toEqual([]);
    // Another scene took the name meanwhile.
    const again = await renameMain(channel, "Stream");
    await add(channel, "Hauptszene");
    expect((await check(channel, [again])).elements[0]).toMatchObject({ new_name: "Hauptszene wiederhergestellt" });
  });

  it("Zurückholen löscht nie eine Szene, auch keine Kopie und keine zurückgeholte", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    await newWidget(channel);
    const irl = await add(channel, "IRL");
    const creation = await lastSeq(channel);
    const copy = await add(channel, "Kopie", "main");
    const copied = await lastSeq(channel);
    for (const seq of [creation, copied]) {
      expect((await changes(channel)).entries.find((entry: Json) => entry.seq === seq)).toMatchObject({ restorable: false });
      const plan = await check(channel, [seq]);
      expect(plan).toMatchObject({ applicable: false, counts: { full: 0, limited: 0 } });
      expect(new Set((plan.elements as Json[]).flatMap(codes))).toEqual(new Set(["not_restorable"]));
    }
    const { seq } = await restore(channel, [await removeScene(channel, irl)]);
    expect(await check(channel, [seq as number])).toMatchObject({ applicable: false });

    // Another change of the same alert is not held up by the copy.
    const before = await alertPlaces(channel, alert);
    const renamed = await renameAlert(channel, alert, "Neu");
    await restore(channel, [copied, renamed]);
    expect((await sql(channel, "SELECT name FROM alert WHERE record_id = ?", alert.record_id as string))[0]!.name).toBe("Tanz");
    expect(await alertPlaces(channel, alert)).toEqual(before);
    expect((await scenes(channel)).map((row) => row.record_id).sort()).toEqual([irl.key, copy.key].sort());
  });

  it("was ein Import an Szenen angelegt hat, bleibt leer stehen, wenn er zurückgenommen wird", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    expect((await importInto(channel, await exportOf(channel))).status).toBe(200);
    const seq = await lastSeq(channel);
    const scene = await add(channel, "Importiert");
    await sql(channel, "DELETE FROM change_entry WHERE seq > ?", seq);
    await sql(channel, "UPDATE change_element SET seq = ? WHERE seq > ?", seq, seq);
    const plan = await check(channel, [seq], { remove_imported: [{ seq }] });
    expect(plan.applicable).toBe(true);
    expect(element(plan, scene.key)).toBeUndefined();
    await restore(channel, [seq], { remove_imported: [{ seq }] });
    expect(await sceneOf(channel, scene.key)).toMatchObject({ name: "Importiert", link_id: scene.linkId });
    expect(await sql(channel, "SELECT * FROM widget_place WHERE overlay = ?", scene.key)).toEqual([]);
    expect(await sql(channel, "SELECT record_id FROM widget")).toEqual([{ record_id: widget.record_id }]);
  });

  it("lehnt Stände ab, die keine Szene ergeben", async () => {
    const channel = await addChannel();
    const row = { id: 1, record_id: "irl", name: "IRL", ...SIZE, revision: 1, updated_at: 1 };
    for (const bad of [{ ...row, name: "" }, { ...row, name: "x".repeat(41) }, { ...row, w: 199 }, { ...row, h: 5_000 }]) {
      const seq = await insertEntry(channel, { action: "delete" });
      await insertElement(channel, seq, { kind: "overlay", key: "irl", state_version: SCHEMA_VERSION, before: bad });
      expect(codes(element(await check(channel, [seq]), "irl")), JSON.stringify(bad)).toEqual(["old_format"]);
    }
  });

  it("Szene löschen, Alert ändern, Szene zurückholen: der Alert läuft wieder an seinem Platz", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const irl = await add(channel, "IRL");
    await placeAlert(channel.id, irl.key, alert.id as number, { x: 5, y: 6, sw: 30 });
    const before = await alertPlaces(channel, alert);
    const seq = await removeScene(channel, irl);
    const renamed = await renameAlert(channel, alert, "Neu");
    await restore(channel, [seq]);
    expect(await alertPlaces(channel, alert)).toEqual(before);
    // Its older state has the place as well, also while the scene is gone.
    await removeScene(channel, (await sceneOf(channel, irl.key).then((row) => ({ key: irl.key, revision: row!.revision as number }))) as StoredOverlay);
    await restore(channel, [renamed]);
    expect(await alertPlaces(channel, alert)).toEqual(before);
  });

  it("Manager dürfen es, und ein Widget verschwindet, wo es nicht mehr liegt", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const widget = await newWidget(channel);
    await changeWidget(channel, widget, { name: "Neu" });
    const change = await lastSeq(channel);
    const irl = await add(channel, "IRL");
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, 1, 2, 30)", widget.id as number, irl.key);
    await show(channel, widget);
    expect(await sql(channel, "SELECT overlay FROM widget_live_overlay ORDER BY overlay")).toHaveLength(2);
    await restore(channel, [change], {}, manager);
    expect(await widgetPlaces(channel, widget)).toEqual(["main"]);
    expect(await sql(channel, "SELECT overlay FROM widget_live_overlay")).toEqual([{ overlay: "main" }]);

    const seq = await removeScene(channel, irl);
    await restore(channel, [seq], {}, manager);
    expect(await sceneOf(channel, irl.key)).toMatchObject({ name: "IRL" });
    expect((await detail(channel, await lastSeq(channel)))[0]).toMatchObject({ kind: "overlay" });
  });

  it("die Seite einer Szene, die ihre alte Größe zurückbekommt, bekommt ihre Widgets noch einmal", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const irl = await add(channel, "IRL");
    await addPlace(channel, widget, irl.key);
    await show(channel, widget);
    await update(channel, irl, { w: 720 });
    const seq = await lastSeq(channel);
    const page = await openPage((request) => env.CHANNEL.getByName(channel.id).fetch(request),
      await signSceneLink(testEnv.LINK_KEY!, channel.id, irl.linkId!), { caps: ["widgets"] });
    sockets.add(page.socket);
    await vi.waitFor(() => expect(page.messages.filter(({ t }) => t === "widgets").at(-1)).toMatchObject({ scene: { ...SIZE, w: 720 } }));
    page.messages.length = 0;
    await restore(channel, [seq]);
    await page.settle();
    expect(page.messages.filter(({ t }) => t === "widgets")).toMatchObject([{ scene: SIZE, items: [{ id: widget.id }] }]);
  });

  it("ruhende Plätze eines Widgets zählen nicht gegen die Grenze", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    for (let index = 0; index < 40; index += 1) await addPlace(channel, widget, `weg-${String(index)}`);
    await changeWidget(channel, widget, { name: "Neu" });
    const seq = await lastSeq(channel);
    await sql(channel, "DELETE FROM widget_place WHERE overlay <> 'main'");
    await restore(channel, [seq]);
    expect(await widgetPlaces(channel, widget)).toHaveLength(41);
  });
});

describe("Topfi in Szenen zurückholen", () => {
  const EMBED = { x: 100, foot: 700, size: 300, subtitles: true };
  const TOPFI = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" };
  const MAIN_SIZE = { w: 1_920, h: 1_080 };

  /** Topfi, switched on, and then moved from the first scene to „IRL“. */
  async function moved(): Promise<{ channel: Channel; irl: StoredOverlay; seq: number }> {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true, embed: EMBED });
    const irl = await add(channel, "IRL");
    return { channel, irl, seq: await moveTo(channel, irl.key) };
  }
  async function moveTo(channel: Channel, overlay: string): Promise<number> {
    await call(channel, "PUT", "/topfi/overlay", { overlay });
    return lastSeq(channel);
  }
  /** As in a channel whose Topfi settings were never saved. */
  const unsaved = (channel: Channel): Promise<unknown> => sql(channel, "DELETE FROM kv WHERE key = 'topfi'");
  const topfiMessages = (page: OverlayPage): Json[] => page.messages.filter(({ t }) => t === "topfi_config") as Json[];

  it("verlegt ihn zurück in die erste Szene und wieder in die andere", async () => {
    const { channel, irl, seq } = await moved();
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 1 } });
    expect(plan.elements[0]).not.toHaveProperty("overwrites");
    const version = await kvOf(channel, "topfi_overlay_config_version") as unknown as number;
    const { seq: undone } = await restore(channel, [seq]);
    expect(await kvOf(channel, "topfi")).toEqual({ enabled: true, embed: EMBED, preview_media_id: null,
      scene_place: topfiScenePlacement(EMBED, MAIN_SIZE) });
    expect(await kvOf(channel, "topfi_overlay_config_version")).toBe(version + 1);

    await restore(channel, [undone as number]);
    expect(await kvOf(channel, "topfi")).toEqual({ enabled: true, embed: EMBED, preview_media_id: null, overlay: irl.key,
      scene_place: topfiScenePlacement(EMBED, SIZE) });
    expect(await kvOf(channel, "topfi_overlay_config_version")).toBe(version + 2);
  });

  it("warnt, wenn er seitdem woanders hin verlegt wurde", async () => {
    const { channel, seq } = await moved();
    const gaming = await add(channel, "Gaming");
    await moveTo(channel, gaming.key);
    expect((await check(channel, [seq])).elements[0]).toMatchObject({ status: "full", overwrites: { actor: { id: channel.id } } });
  });

  it("bleibt, wo er ist, wenn es die Szene nicht mehr gibt, und kommt mit ihr zurück", async () => {
    const { channel, irl } = await moved();
    const back = await moveTo(channel, "main");
    const seq = await removeScene(channel, irl);
    const alone = await check(channel, [back]);
    expect(alone).toMatchObject({ applicable: false, counts: { limited: 1 } });
    expect(alone.elements[0]).toMatchObject({ issues: [{ code: "overlay_missing", name: "IRL" }] });
    expect(alone.elements[0]).not.toHaveProperty("overwrites");

    // With another placement that still comes back.
    await call(channel, "PUT", "/topfi", { embed: { x: 900 } });
    await restore(channel, [back]);
    expect(await kvOf(channel, "topfi")).toEqual({ enabled: true, embed: EMBED, preview_media_id: null,
      scene_place: topfiScenePlacement(EMBED, MAIN_SIZE) });

    expect(await check(channel, [back, seq])).toMatchObject({ applicable: true, counts: { full: 2 } });
    await restore(channel, [back, seq]);
    expect(await kvOf(channel, "topfi")).toMatchObject({ overlay: irl.key, scene_place: topfiScenePlacement(EMBED, SIZE) });
  });

  it("holt auch den ersten Umzug zurück, wenn Topfi nie gespeichert war", async () => {
    const channel = await addChannel();
    const irl = await add(channel, "IRL");
    await unsaved(channel);
    const seq = await moveTo(channel, irl.key);
    expect(await kvOf(channel, "topfi")).toEqual({ overlay: irl.key });
    expect(await check(channel, [seq])).toMatchObject({ applicable: true, counts: { full: 1 } });
    const { seq: undone } = await restore(channel, [seq]);
    expect(await kvOf(channel, "topfi")).toBeNull();
    await restore(channel, [undone as number]);
    expect(await kvOf(channel, "topfi")).toEqual({ overlay: irl.key });
  });

  it("holt einen Umzug auch zurück, wenn nur der Schalter und keine Platzierung gespeichert ist", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    const irl = await add(channel, "IRL");
    await unsaved(channel);
    await moveTo(channel, irl.key);
    // Removing the credentials adds the switch to settings that have nothing but the scene.
    await call(channel, "DELETE", "/topfi/secrets");
    const seq = await moveTo(channel, "main");
    await restore(channel, [seq]);
    expect(await kvOf(channel, "topfi")).toEqual({ enabled: false, overlay: irl.key });
  });

  it("solange Topfi beschäftigt ist, wird er nicht verlegt, alles andere geht", async () => {
    const { channel, seq } = await moved();
    await sql(channel, `INSERT INTO event (message_id, event_type, event_version, received_at, occurred_at, status, payload)
      VALUES ('spricht', 'channel.cheer', '1', 1, 1, 'delegating', '{}')`);
    const { version, topfi } = { version: await kvOf(channel, "topfi_overlay_config_version"), topfi: await kvOf(channel, "topfi") };
    expect(await refused(channel, [seq])).toEqual([409,
      { error: "in_use", used_by: [{ kind: "event", id: expect.any(Number), name: "delegating" }] }]);
    expect([await kvOf(channel, "topfi_overlay_config_version"), await kvOf(channel, "topfi")]).toEqual([version, topfi]);
    await call(channel, "PUT", "/topfi", { embed: { x: 900 } });
    await restore(channel, [await lastSeq(channel)]);
    expect(await kvOf(channel, "topfi")).toMatchObject({ overlay: topfi!.overlay as string, embed: EMBED });
  });

  it("auch eine Szene, die seine Einstellungen noch nennen, holt ihn erst danach zurück", async () => {
    const { channel, irl } = await moved();
    await moveTo(channel, "main");
    const seq = await removeScene(channel, irl);
    // As after work on the tables: the settings name a scene that is gone, so Topfi is in the first one.
    await store(channel, (ctx) => { ctx.writeKv("topfi", JSON.stringify({ ...JSON.parse(ctx.readKv("topfi")!), overlay: irl.key })); });
    await sql(channel, `INSERT INTO event (message_id, event_type, event_version, received_at, occurred_at, status, payload)
      VALUES ('spricht', 'channel.cheer', '1', 1, 1, 'delegating', '{}')`);
    expect(await refused(channel, [seq])).toMatchObject([409, { error: "in_use" }]);
    expect(await sceneOf(channel, irl.key)).toBeUndefined();
    await sql(channel, "DELETE FROM event");
    const version = await kvOf(channel, "topfi_overlay_config_version") as unknown as number;
    await restore(channel, [seq]);
    expect(await kvOf(channel, "topfi_overlay_config_version")).toBe(version + 1);
  });

  it("nimmt den Seiten der alten Szene Topfi weg, einer getrennten beim Wiederverbinden", async () => {
    const { channel, irl, seq } = await moved();
    const tokens = { irl: await signSceneLink(testEnv.LINK_KEY!, channel.id, irl.linkId!),
      main: await signLink(testEnv.LINK_KEY!, channel.id, "o", (await channel.rpc.getLinkGenerations!() as { overlay: number }).overlay) };
    const open = async (token: string): Promise<OverlayPage> => {
      const page = await openPage((request) => env.CHANNEL.getByName(channel.id).fetch(request), token);
      sockets.add(page.socket);
      await page.settle();
      await channel.rpc.drainBackgroundWorkForTest!();
      await page.settle();
      return page;
    };
    const old = [await open(tokens.irl), await open(tokens.irl)];
    const gone = await open(tokens.irl);
    const main = await open(tokens.main);
    expect(topfiMessages(gone).at(-1)!.src).toEqual(expect.any(String));
    gone.socket.close(1000, "gone");
    await vi.waitFor(async () => expect(await runInDurableObject(env.CHANNEL.getByName(channel.id),
      (_instance: unknown, state: DurableObjectState) => state.getWebSockets("overlay").length)).toBe(3));
    // The next page of the scene takes over from the one that is gone and gets the settings once more.
    await vi.waitFor(() => expect(old.some((page) => topfiMessages(page).length > 1)).toBe(true));
    for (const page of [...old, main]) page.messages.length = 0;

    await restore(channel, [seq]);
    await channel.rpc.drainBackgroundWorkForTest!();
    for (const page of [...old, main]) await page.settle();
    for (const page of old) expect(topfiMessages(page)).toEqual([expect.objectContaining({ src: null })]);
    expect(topfiMessages(main).at(-1)).toMatchObject({ src: expect.any(String), scene: MAIN_SIZE });
    expect(topfiMessages(await open(tokens.irl))).toEqual([expect.objectContaining({ src: null })]);
  });

  it("bekommt eine neue Fassung, wenn nur seine Szene ihre alte Größe zurückbekommt", async () => {
    const { channel, irl } = await moved();
    await update(channel, irl, { w: 720 });
    const seq = await lastSeq(channel);
    const version = await kvOf(channel, "topfi_overlay_config_version") as unknown as number;
    await restore(channel, [seq]);
    expect(await kvOf(channel, "topfi_overlay_config_version")).toBe(version + 1);
    const gaming = await add(channel, "Gaming");
    await update(channel, gaming, { w: 720 });
    await restore(channel, [await lastSeq(channel)]);
    expect(await kvOf(channel, "topfi_overlay_config_version")).toBe(version + 1);
  });
});

describe("Eine auf einmal gespeicherte Szene zurückholen", () => {
  const EMBED = { x: 192, foot: 700, size: 300, subtitles: true };
  const TOPFI = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" };
  const FRAME = { w: 800, h: 600, x: 10, y: 20, sw: 30 };
  const [WIDE, SQUARE] = [{ w: 1_920, h: 1_080 }, { w: 1_080, h: 1_080 }];

  /** Size, an alert, two widgets, of which one is new here and one leaves and was shown, and Topfi, all in one entry. */
  async function saved(where: "main" | "irl") {
    const channel = await addChannel();
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true, embed: EMBED });
    const irl = await add(channel, "IRL");
    const key = where === "main" ? "main" : irl.key;
    if (key !== "main") await call(channel, "PUT", "/topfi/overlay", { overlay: key });
    const doc = (await call(channel, "GET", "/alerts")).alerts[0].doc as Json;
    const alert = await alertInFirstScene(channel.id,
      await call(channel, "POST", "/alerts", { name: "Tanz", doc: { ...doc, frame: FRAME }, expected_revision: 0 }));
    const words = await newWidget(channel);
    const banner = await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner" });
    if (key !== "main") await addPlace(channel, words, key);
    await show(channel, words);
    const state = async (): Promise<Json> => ({
      size: ((await call(channel, "GET", "/overlays")).overlays as Json[]).filter((item) => item.key === key).map(({ w, h }) => ({ w, h }))[0],
      box: (await call(channel, "GET", "/config")).config.alert_box ?? null,
      alert: (({ doc: { frame }, places }) => ({ frame, places }))(await call(channel, "GET", `/alerts/${String(alert.id)}`)),
      widgets: ((await call(channel, "GET", "/widgets")).widgets as Json[]).map(({ id, places }) => ({ id, places })),
      topfi: await kvOf(channel, "topfi") });
    const before = await state();
    await call(channel, "PUT", `/overlays/${key}/content`, {
      size: { from: key === "main" ? WIDE : SIZE, to: SQUARE },
      alerts: [{ id: alert.id, record_id: alert.record_id, placed: true, on: key !== "main", x: { from: 10, to: 50 } }],
      widgets: [{ id: words.id, record_id: words.record_id, placed: false }, { id: banner.id, record_id: banner.record_id, placed: true }],
      topfi: { x: { from: 10, to: 20 } } });
    return { channel, key, alert, words, banner, before, state, seq: await lastSeq(channel) };
  }

  it.each(["main", "irl"] as const)("der gemischte Eintrag kommt ganz zurück, Ausgeblendetes nicht (%s)", async (where) => {
    const { channel, before, state, seq, words, key } = await saved(where);
    const after = await state();
    expect(after.size).toEqual(SQUARE);
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 5 } });
    const { seq: undone } = await restore(channel, [seq]);
    // Without a size in the settings the first scene had the one that is stored now.
    expect(await state()).toEqual({ ...before, ...(where === "main" ? { box: (await state()).box } : {}) });
    const shownIn = ((await call(channel, "GET", "/widgets")).widgets as Json[]).find(({ id }) => id === words.id)!.shown_in as string[];
    expect(shownIn).not.toContain(key);
    await restore(channel, [undone as number]);
    expect(await state()).toEqual(after);
  });

  it("fehlt der Stand eines Elements, nennt ihn die Vorschau, und der Rest kommt zurück", async () => {
    const { channel, alert, before, state, seq } = await saved("irl");
    const { alert: moved } = await state();
    await sql(channel, "UPDATE change_element SET before = NULL, state_bytes = 0 WHERE seq = ? AND element_key = ?", seq, alert.record_id as string);
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 4, impossible: 1 } });
    expect(element(plan, alert.record_id as string)).toMatchObject({ status: "impossible", name: "Tanz" });
    expect(codes(element(plan, alert.record_id as string))).toEqual(["state_lost"]);
    await restore(channel, [seq]);
    expect(await state()).toEqual({ ...before, alert: moved });
  });
});

describe("Ruhende Plätze nach Ablauf der Frist", () => {
  const expire = async (channel: Channel, seq: number): Promise<void> => {
    await sql(channel, "UPDATE change_entry SET expires_at = 1 WHERE seq = ?", seq);
    await store(channel, (ctx) => { trimDueChanges(ctx, Date.now()); });
  };

  it("verschwinden erst, wenn weder die Szene noch Alert oder Widget einen Eintrag hat", async () => {
    const channel = await addChannel();
    const [tanz, jubel] = [await newAlert(channel, "Tanz"), await newAlert(channel, "Jubel")];
    const widget = await newWidget(channel);
    await sql(channel, "DELETE FROM change_entry");
    await sql(channel, "DELETE FROM change_element");
    const irl = await add(channel, "IRL");
    const creation = await lastSeq(channel);
    for (const alert of [tanz, jubel]) await placeAlert(channel.id, irl.key, alert.id as number);
    await addPlace(channel, widget, irl.key);
    const other = await add(channel, "Bleibt");
    await placeAlert(channel.id, other.key, tanz.id as number);
    const renamed = await renameAlert(channel, tanz, "Neu");
    const changed = (await changeWidget(channel, widget, { name: "Neu" }), await lastSeq(channel));
    const deletion = await removeScene(channel, irl);
    const dormant = async (): Promise<unknown[]> => [
      (await sql(channel, "SELECT alert_record_id AS key FROM overlay_alert WHERE overlay = ?", irl.key)).map((row) => row.key as string).sort(),
      await sql(channel, "SELECT widget_id FROM widget_place WHERE overlay = ?", irl.key)];
    const all = [[tanz.record_id, jubel.record_id].sort(), [{ widget_id: widget.id }]];

    await expire(channel, creation);
    expect(await dormant()).toEqual(all);
    const print = await store(channel, (ctx) => readElementState(ctx, "alert", tanz.record_id as string)!.print);
    // The scene cannot come back any more, but the states of the two that were changed still count its place.
    await expire(channel, deletion);
    expect(await dormant()).toEqual([[tanz.record_id], [{ widget_id: widget.id }]]);
    expect(await store(channel, (ctx) => readElementState(ctx, "alert", tanz.record_id as string)!.print)).toBe(print);
    expect((await check(channel, [renamed])).elements[0]).not.toHaveProperty("overwrites");
    await expire(channel, renamed);
    expect(await dormant()).toEqual([[], [{ widget_id: widget.id }]]);
    await expire(channel, changed);
    expect(await dormant()).toEqual([[], []]);
    expect(await alertPlaces(channel, tanz)).toMatchObject([{ overlay: other.key }, { overlay: "main" }]);
    expect(await widgetPlaces(channel, widget)).toEqual(["main"]);
  });

  it("auch die eines gelöschten Alerts", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    await placeAlert(channel.id, "main", alert.id as number, { on: false });
    const created = await lastSeq(channel);
    const seq = await remove(channel, "/alerts", alert);
    await expire(channel, created);
    expect(await alertPlaces(channel, alert)).toHaveLength(1);
    await expire(channel, seq);
    expect(await alertPlaces(channel, alert)).toEqual([]);
  });
});
