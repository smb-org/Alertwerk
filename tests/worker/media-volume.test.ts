import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { sceneForTarget } from "../../src/channel/overlay-caps";
import type { AlertTarget } from "../../src/channel/delivery";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { fixtureFor } from "../../src/fixtures";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import type { AlertDocument, ResolvedScene } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import {
  cleanupPersonalMedia, mediaDocument, mediaUrl, person, personalAlert, setupPersonalMedia, videoLayer,
  type AlertMessage, type PersonalMediaFixture
} from "./personal-media-fixtures";

afterEach(cleanupPersonalMedia);

const clipOf = (alert: AlertMessage) => alert.scene.layers.find((layer) => layer.id === "clip")!;

const setVolume = (test: PersonalMediaFixture, id: number, volume: number | null) =>
  test.request(`/media/${String(id)}`, "PATCH", { volume }, 200);

const stored = async (test: PersonalMediaFixture, id: number) => (await test.sql<{ name: string; volume: number | null;
  trim_start_ms: number | null; trim_end_ms: number | null }>(
  "SELECT name, volume, trim_start_ms, trim_end_ms FROM media WHERE id = ?", id))[0]!;

/** An alert with one video layer behind the sub rule. */
async function singleAlert(test: PersonalMediaFixture, patch: Partial<AlertDocument> = {}) {
  const id = await test.video("clip");
  const alertId = await test.createAlert(mediaDocument([videoLayer(id, { audio: true })], patch));
  await test.addRule([{ type: "alert", alert_id: alertId }], null);
  return { id, alertId };
}

describe("PATCH /media/:id mit Lautstärke", () => {
  it("speichert 0 bis 1, legt 1 als null ab und zeigt das Feld in der Liste", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("clip");
    for (const [sent, kept] of [[0, 0], [0.5, 0.5], [1, null], [null, null]] as const) {
      expect(await setVolume(test, id, sent)).toMatchObject({ id, volume: kept });
      expect((await stored(test, id)).volume).toBe(kept);
    }
    await setVolume(test, id, 0.25);
    const { media } = await test.request("/media", "GET", undefined, 200) as { media: Array<Record<string, unknown>> };
    expect(media.find((item) => item.id === id)).toMatchObject({ volume: 0.25 });
  });

  it("legt volle Prozent ab; was auf 100 % rundet, wird null", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("clip");
    for (const [sent, kept] of [[0.001, 0], [0.004, 0], [0.006, 0.01], [0.555, 0.56], [0.994, 0.99], [0.999, null]] as const) {
      expect(await setVolume(test, id, sent), String(sent)).toMatchObject({ volume: kept });
      expect((await stored(test, id)).volume).toBe(kept);
    }
  });

  it("lehnt Werte außerhalb, fremde Typen und unendliche Zahlen ab", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("clip");
    await setVolume(test, id, 0.5);
    for (const volume of [-0.01, 1.01, 50, "0.5", true, {}]) {
      expect(await test.request(`/media/${String(id)}`, "PATCH", { volume }, 400), JSON.stringify(volume))
        .toMatchObject({ fields: [{ field: "volume", code: "range" }] });
    }
    // JSON.stringify would turn it into null: the text goes as a client could send it.
    const infinite = await test.instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" }, body: '{"volume":1e999}' }));
    expect(infinite.status).toBe(400);
    expect((await stored(test, id)).volume).toBe(0.5);
  });

  it("lehnt das Feld bei allem außer Videos ab, auch als null, und ändert dann nichts", async () => {
    const test = await setupPersonalMedia();
    const id = await test.image("bild");
    for (const volume of [0.5, 1, null]) {
      expect(await test.request(`/media/${String(id)}`, "PATCH", { name: "neu", volume }, 400))
        .toMatchObject({ fields: [{ field: "volume", code: "not_video" }] });
    }
    expect(await stored(test, id)).toMatchObject({ name: "bild", volume: null });
  });

  it("nennt das Feld auch im Papierkorb", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("clip");
    await setVolume(test, id, 0.2);
    const deleted = await test.instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" }, body: "{}" }));
    expect(deleted.status, await deleted.text()).toBeLessThan(300);
    const { media } = await test.request("/media/trash", "GET", undefined, 200) as { media: Array<Record<string, unknown>> };
    expect(media).toMatchObject([{ id, volume: 0.2 }]);
  });

  it("ändert nur, was die Anfrage nennt", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("clip", 8_000);
    await setVolume(test, id, 0.3);
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 5_000 }, 200);
    await test.request(`/media/${String(id)}`, "PATCH", { name: "neu" }, 200);
    expect(await stored(test, id)).toEqual({ name: "neu", volume: 0.3, trim_start_ms: 1_000, trim_end_ms: 5_000 });
    await setVolume(test, id, 0.6);
    expect(await stored(test, id)).toEqual({ name: "neu", volume: 0.6, trim_start_ms: 1_000, trim_end_ms: 5_000 });
  });
});

describe("Migration 20", () => {
  it("ergänzt die Spalte; bestehende Videos bleiben unverändert laut", async () => {
    const test = await setupPersonalMedia();
    const id = await test.video("alt");
    await test.sql("ALTER TABLE media DROP COLUMN volume");
    await test.sql("ALTER TABLE media DROP COLUMN loudness");
    await test.sql("UPDATE kv SET value = '19' WHERE key = 'schema_version'");
    await evictDurableObject(env.CHANNEL.getByName(test.channelId), { webSockets: "close" });

    const { media } = await test.request("/media", "GET", undefined, 200) as { media: Array<Record<string, unknown>> };
    expect(media.find((item) => item.id === id)).toMatchObject({ volume: null });
    const version = await runInDurableObject(test.stub, (_object, state) =>
      state.storage.sql.exec("SELECT value FROM kv WHERE key = 'schema_version'").one().value);
    expect(version).toBe(String(SCHEMA_VERSION));
  });
});

describe("Lautstärke in der Szene", () => {
  it("steht an der Ebene, lässt die des Alerts stehen und fehlt ohne Einstellung", async () => {
    const test = await setupPersonalMedia();
    const { id } = await singleAlert(test, { volume: 0.8 });
    const before = await test.play("before");
    expect(clipOf(before).media).not.toHaveProperty("volume");

    await setVolume(test, id, 0.5);
    const quiet = await test.play("quiet");
    expect(quiet.scene.volume).toBe(0.8);
    expect(clipOf(quiet).media).toMatchObject({ volume: 0.5 });
    expect((await test.render("quiet")).scene).toMatchObject({ layers: expect.arrayContaining([
      expect.objectContaining({ id: "clip", media: expect.objectContaining({ volume: 0.5 }) })]) });

    // A replay plays what was stored with the event.
    await setVolume(test, id, null);
    expect(clipOf((await test.replay("quiet")).alert).media).toMatchObject({ volume: 0.5 });
    expect(clipOf((await test.replay("before")).alert).media).not.toHaveProperty("volume");
  });

  it("gilt auch zusammen mit dem Zuschnitt und für „stumm“", async () => {
    const test = await setupPersonalMedia();
    const { id } = await singleAlert(test);
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 3_000, volume: 0 }, 200);
    expect(clipOf(await test.play("cut")).media).toMatchObject({ volume: 0, trim: { start_ms: 1_000, end_ms: 3_000 } });
  });

  it("gilt beim Test eines Alerts", async () => {
    const test = await setupPersonalMedia();
    const { id, alertId } = await singleAlert(test);
    await setVolume(test, id, 0.2);
    expect(await test.instance.ingest("channel.subscribe", "1", "forced", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: test.channelId, actorId: "1001" }),
      { isTest: true, forceAlertId: alertId })).toBe("accepted");
    expect(clipOf(await test.deliver()).media).toMatchObject({ volume: 0.2 });
  });

  it.each([["mit Medienliste", true], ["ohne Medienliste", false]] as const)(
    "gehört beim Video der Person zum gespielten Video, nicht zu dem der Ebene (%s)", async (_name, list) => {
      const test = await setupPersonalMedia();
      const { own, videos } = await personalAlert(test, { list, durations: [5_000] });
      await setVolume(test, own[0]!, 0.9);
      await setVolume(test, own[1]!, 0.9);
      await setVolume(test, videos[0]!, 0.4);
      const first = await test.play("first", "1001");
      expect(mediaUrl(first)).toContain("media%2Fa?");
      expect(clipOf(first).media).toMatchObject({ volume: 0.4 });
      // The video of the second person has none of its own.
      await test.addRule([{ type: "alert", alert_id: (await test.sql<{ id: number }>(
        "SELECT MAX(id) AS id FROM alert"))[0]!.id }], [person("1003", [await test.video("z")])]);
      expect(clipOf(await test.play("second", "1003")).media).not.toHaveProperty("volume");
    });

  it("gilt je Eintrag der Medienliste", async () => {
    const test = await setupPersonalMedia();
    const videos = [await test.video("own-a"), await test.video("own-b")];
    const alertId = await test.createAlert(mediaDocument([videoLayer(videos[0]!, { media_list: { ids: videos } })]));
    await test.addRule([{ type: "alert", alert_id: alertId }], null);
    await setVolume(test, videos[0]!, 0.1);
    await setVolume(test, videos[1]!, 0.7);
    const played = new Map<string, number | undefined>();
    for (const id of ["one", "two", "three", "four", "five", "six"]) {
      const alert = await test.play(id);
      played.set(mediaUrl(alert)!.split("?")[0]!, clipOf(alert).media?.volume);
    }
    // The list never plays the same entry twice in a row.
    expect([...played.values()].sort()).toEqual([0.1, 0.7]);
  });

  it("bleibt in jeder Szene erhalten, auch mit deren eigenem Token", () => {
    const scene: ResolvedScene = { canvas: { w: 1920, h: 1080 }, state: "normal", visual_ms: 1, visible_ms: 1, volume: 1,
      sound: null, tts: null, layers: [{ id: "clip", type: "video", x: 0, y: 0, w: 1, h: 1, z: 0, opacity: 1,
        enter: createStandardAlertDocument().layers[0]!.enter, exit: createStandardAlertDocument().layers[0]!.exit,
        media: { url: "/media/a?t=old", kind: "video", volume: 0.5 } }] };
    const target = { overlay: { key: "second", view: { place: null, mediaToken: "new" } } } as unknown as AlertTarget;
    expect(sceneForTarget(scene, target, true).layers[0]!.media).toEqual({ url: "/media/a?t=new", kind: "video", volume: 0.5 });
  });
});
