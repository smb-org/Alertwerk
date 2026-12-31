import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { readElementState } from "../../src/channel/changes/state";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import {
  cleanupPersonalMedia, mediaDocument, setupPersonalMedia, videoLayer, type PersonalMediaFixture
} from "./personal-media-fixtures";

afterEach(cleanupPersonalMedia);

type Json = Record<string, unknown>;

async function setup() {
  const test = await setupPersonalMedia();
  const id = await test.video("clip", 8_000);
  const item = async (): Promise<Json> => ((await test.request("/media", "GET", undefined, 200)).media as Json[])
    .find((entry) => entry.id === id)!;
  /** What a browser sends that measured the video as it is now. */
  const body = async (patch: Json = {}): Promise<Json> => {
    const { url, trim_start_ms, trim_end_ms } = await item();
    return { state: "ok", lufs: -18.5, url, trim_start_ms, trim_end_ms, ...patch };
  };
  const put = (value: Json, status = 200) => test.request(`/media/${String(id)}/loudness`, "PUT", value, status);
  const loudness = async () => (await item()).loudness;
  return { test, id, item, body, put, loudness };
}

const column = async (test: PersonalMediaFixture, id: number): Promise<unknown> =>
  (await test.sql<{ loudness: string | null }>("SELECT loudness FROM media WHERE id = ?", id))[0]!.loudness;

describe("PUT /media/:id/loudness", () => {
  it("speichert den Messwert und zeigt ihn ohne den Schlüssel der Datei", async () => {
    const { test, id, body, put, loudness, item } = await setup();
    expect(await loudness()).toBeNull();
    expect(await put(await body())).toEqual({ id, loudness: { state: "ok", lufs: -18.5 } });
    expect(await loudness()).toEqual({ state: "ok", lufs: -18.5 });
    const renamed = await test.request(`/media/${String(id)}`, "PATCH", { name: "neu" }, 200);
    expect(renamed.loudness).toEqual({ state: "ok", lufs: -18.5 });
    for (const shown of [renamed, await item()]) {
      expect(shown).not.toHaveProperty("r2_key");
      expect(JSON.stringify(shown)).not.toContain("r2_key");
    }
  });

  it("nimmt silent und unreadable ohne Wert; ok überschreibt unreadable, nicht umgekehrt", async () => {
    const { body, put, loudness } = await setup();
    const without = async (state: string) => body({ state, lufs: undefined });
    expect(await put(await without("unreadable"))).toMatchObject({ loudness: { state: "unreadable", lufs: null } });
    await put(await body());
    expect(await put(await without("unreadable"))).toMatchObject({ loudness: { state: "ok", lufs: -18.5 } });
    expect(await loudness()).toEqual({ state: "ok", lufs: -18.5 });
    expect(await put(await without("silent"))).toMatchObject({ loudness: { state: "silent", lufs: null } });
    expect(await put(await without("unreadable"))).toMatchObject({ loudness: { state: "unreadable" } });
  });

  it("unreadable ersetzt ein ok, das nicht mehr gilt", async () => {
    const { test, id, body, put } = await setup();
    await put(await body());
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 4_000 }, 200);
    expect(await put(await body({ state: "unreadable", lufs: undefined }))).toMatchObject({ loudness: { state: "unreadable" } });
  });

  it.each([
    ["fremder Schlüssel", { extra: 1 }, "extra"],
    ["fremder Zustand", { state: "laut" }, "state"],
    ["kein Wert", { lufs: undefined }, "lufs"],
    ["Wert als Text", { lufs: "-10" }, "lufs"],
    ["Wert zu klein", { lufs: -70.1 }, "lufs"],
    ["Wert zu groß", { lufs: 10.1 }, "lufs"],
    ["Wert bei silent", { state: "silent" }, "lufs"],
    ["Wert null bei unreadable", { state: "unreadable", lufs: null }, "lufs"],
    ["ohne url", { url: undefined }, "url"],
    ["ohne Start", { trim_start_ms: undefined }, "trim_start_ms"],
    ["Ende als Text", { trim_end_ms: "4" }, "trim_end_ms"]
  ])("lehnt ab: %s", async (_name, patch, field) => {
    const { test, id, body, put } = await setup();
    const sent = JSON.parse(JSON.stringify(await body(patch as Json))) as Json;
    expect(await put(sent, 400)).toMatchObject({ fields: [{ field }] });
    expect(await column(test, id)).toBeNull();
  });

  it("nimmt die Grenzen des Wertes an", async () => {
    const { body, put } = await setup();
    for (const lufs of [-70, 10]) expect(await put(await body({ lufs }))).toMatchObject({ loudness: { lufs } });
  });

  it("antwortet 404 für Fehlendes und den Papierkorb, 400 für alles außer Videos", async () => {
    const { test, id, body, put } = await setup();
    const sent = await body();
    await test.request("/media/99999/loudness", "PUT", sent, 404);
    const image = await test.image("bild");
    expect(await test.request(`/media/${String(image)}/loudness`, "PUT", sent, 400))
      .toMatchObject({ fields: [{ field: "state", code: "not_video" }] });
    await test.trash(id);
    expect(await put(sent, 404)).toMatchObject({ error: "media_not_found" });
  });

  it("antwortet 409, wenn Datei oder Zuschnitt inzwischen andere sind", async () => {
    const { test, id, body, put, loudness } = await setup();
    const before = await body();
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 4_000 }, 200);
    expect(await put(before, 409)).toMatchObject({ error: "media_changed" });
    expect(await put(await body({ url: "/media/andere" }), 409)).toMatchObject({ error: "media_changed" });
    expect(await loudness()).toBeNull();
  });

  it("verfällt mit Zuschnitt und Datei von selbst und gilt nach deren Rücknahme wieder", async () => {
    const { test, id, body, put, loudness } = await setup();
    await put(await body());
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 4_000 }, 200);
    expect(await loudness()).toBeNull();
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: null, trim_end_ms: null }, 200);
    expect(await loudness()).toEqual({ state: "ok", lufs: -18.5 });
    // As a replaced file or a restore does it: no write clears the column.
    const [{ r2_key }] = await test.sql<{ r2_key: string }>("SELECT r2_key FROM media WHERE id = ?", id) as [{ r2_key: string }];
    await test.sql("UPDATE media SET r2_key = ? WHERE id = ?", `${r2_key}-neu`, id);
    expect(await loudness()).toBeNull();
    expect(await column(test, id)).not.toBeNull();
  });

  it("schreibt keinen Eintrag, ändert den Fingerabdruck nicht und überlebt den Papierkorb", async () => {
    const { test, id, body, put, loudness } = await setup();
    await test.request(`/media/${String(id)}`, "PATCH", { volume: 0.5 }, 200);
    const history = () => test.sql("SELECT COUNT(*) AS entries FROM change_entry");
    const print = () => runInDurableObject(test.stub, (_object, state) => readElementState({ sql: state.storage.sql,
      readKv: () => null }, "media", String(id))!);
    const [entries, state] = [await history(), await print()];
    await put(await body());
    expect(await history()).toEqual(entries);
    expect(await print()).toEqual(state);
    expect(state.row).not.toHaveProperty("loudness");

    await test.trash(id);
    await test.trash(id, false);
    expect(await loudness()).toEqual({ state: "ok", lufs: -18.5 });
  });

  it("erreicht die Szene nicht", async () => {
    const { test, id, body, put } = await setup();
    const alertId = await test.createAlert(mediaDocument([videoLayer(id, { audio: true })]));
    await test.addRule([{ type: "alert", alert_id: alertId }], null);
    const before = await test.play("before");
    await put(await body());
    const after = await test.play("after");
    expect(after.scene).toEqual(before.scene);
    expect(JSON.stringify(after)).not.toContain("loudness");
  });
});

describe("Migration 21", () => {
  it("ergänzt die Spalte; bestehende Videos sind nie gemessen und bleiben sonst gleich", async () => {
    const { test, id, item } = await setup();
    await test.request(`/media/${String(id)}`, "PATCH", { volume: 0.3 }, 200);
    await test.sql("ALTER TABLE media DROP COLUMN loudness");
    await test.sql("UPDATE kv SET value = '20' WHERE key = 'schema_version'");
    await evictDurableObject(env.CHANNEL.getByName(test.channelId), { webSockets: "close" });

    expect(await item()).toMatchObject({ loudness: null, volume: 0.3 });
    expect(await test.sql("SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: String(SCHEMA_VERSION) }]);
  });
});
