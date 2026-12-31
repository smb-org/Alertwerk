import { afterEach, describe, expect, it } from "vitest";
import type { AllowMissing } from "../../src/channel/config-import";
import type { ChangeActor } from "../../src/shared/changes";
import { testActor } from "./actor";
import { cleanupPersonalMedia, mediaDocument, mediaUrl, person, personalAlert, setupPersonalMedia, videoLayer,
  type PersonalMediaFixture } from "./personal-media-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Transfer {
  exportConfig(): Promise<{ status: number; json: string }>;
  importConfig(body: unknown, allowMissing: AllowMissing, actor: ChangeActor): Promise<{ status: number; json: string }>;
}

afterEach(cleanupPersonalMedia);

async function exportOf(test: PersonalMediaFixture): Promise<Json> {
  const result = await (test.instance as unknown as Transfer).exportConfig();
  expect(result.status).toBe(200);
  return JSON.parse(result.json) as Json;
}

async function importInto(test: PersonalMediaFixture, body: Json, allowMissing: AllowMissing = false,
  status = 200): Promise<Json> {
  const result = await (test.instance as unknown as Transfer).importConfig(body, allowMissing, testActor);
  expect(result.status, result.json).toBe(status);
  return JSON.parse(result.json) as Json;
}

/** Die Zeilen der Tabelle in der einzigen Regel mit Tabelle: Person und Videos. */
const table = (exported: Json): Array<[string, number[]]> => (exported.rules as Json[])
  .find((rule) => rule.name === "Persönlich")!.conditions.all[0].value.people
  .map((row: Json) => [row.user_id, row.media_ids]);

/** Quellkanal mit `own-a` = 1, `own-b` = 2, `a` = 3 und `b` = 4; `1001` und `1002` haben `a` und `b`. */
async function source(): Promise<{ test: PersonalMediaFixture; exported: Json; a: number; b: number }> {
  const test = await setupPersonalMedia();
  const { videos } = await personalAlert(test);
  return { test, exported: await exportOf(test), a: videos[0]!, b: videos[1]! };
}

/** Zwei Videos mit demselben Namen; der Speicherschlüssel der Fixture braucht beim Anlegen verschiedene. */
async function twins(test: PersonalMediaFixture, names: [string, string]): Promise<[number, number]> {
  const ids: [number, number] = [await test.video(names[0]), await test.video(names[1])];
  for (const id of ids) await test.sql("UPDATE media SET name = 'gleich' WHERE id = ?", id);
  return ids;
}

/** Sub-Regel mit Tabelle; ihre Aktion braucht nur irgendeinen Alert. */
async function ruleWith(test: PersonalMediaFixture, people: Array<ReturnType<typeof person>> | null,
  more: unknown[] = []): Promise<void> {
  const alertId = await test.createAlert(mediaDocument([]));
  await test.addRule([{ type: "alert", alert_id: alertId }], people, {}, more);
}

/** Zielkanal, dessen Videos in dieser Reihenfolge angelegt sind; die IDs sind damit andere als in der Quelle. */
async function target(names: string[]): Promise<{ test: PersonalMediaFixture; ids: Record<string, number> }> {
  const test = await setupPersonalMedia();
  const ids: Record<string, number> = {};
  for (const name of names) ids[name] = await test.video(name);
  return { test, ids };
}

describe("Export der Videos je Person", () => {
  it("enthält die Tabelle unverändert, in einer Datei der Version 2", async () => {
    const { exported, a, b } = await source();
    expect(exported.version).toBe(2);
    const rule = (exported.rules as Json[]).find((item) => item.name === "Persönlich")!;
    expect(rule.conditions.all).toEqual([{ field: "twitch.user_id", op: "personal_media",
      value: { people: [person("1001", [a, b]), person("1002", [a, b])] } }]);
  });
});

describe("Import der Videos je Person", () => {
  it("schreibt die IDs um, auch wenn die Quell-ID im Ziel ein anderes Video ist", async () => {
    const { exported, a, b } = await source();
    const { test, ids } = await target(["own-a", "own-b", "fremd-a", "fremd-b", "b", "a"]);
    expect([ids["fremd-a"], ids["fremd-b"]]).toEqual([a, b]);

    expect(await importInto(test, exported)).toMatchObject({ ok: true, missing_media: [] });
    expect(table(await exportOf(test))).toEqual([["1001", [ids.a, ids.b]], ["1002", [ids.a, ids.b]]]);

    await test.setLastPlayed(JSON.stringify([["1001", ids.b]]));
    await test.enqueue("nach-import");
    const alert = await test.deliver();
    expect(await test.chosen("nach-import")).toBe(ids.a);
    expect(mediaUrl(alert)).toContain("%2Fmedia%2Fa?");
    expect(await test.render("nach-import")).toMatchObject({ media_choice: { name: "a", personal: true } });
  });

  it("fragt bei einem fehlenden Video nach und lässt es erst bestätigt weg, die Person bleibt", async () => {
    const { exported, b } = await source();
    (exported.rules as Json[]).find((rule) => rule.name === "Persönlich")!.conditions.all[0].value.people[1].media_ids = [b];
    // Die Quell-ID von `b` gibt es im Ziel, sie ist dort ein anderes Video.
    const { test, ids } = await target(["own-a", "own-b", "a", "fremd"]);
    expect(ids.fremd).toBe(b);
    const before = await exportOf(test);

    const rejected = await importInto(test, exported, false, 409);
    expect(rejected).toMatchObject({ error: "missing_references",
      missing_media: [{ id: b, name: "b", kind: "video", bytes: 1 }] });
    expect(await exportOf(test)).toEqual(before);

    expect(await importInto(test, exported, true)).toMatchObject({ ok: true, missing_media: [{ id: b }] });
    expect(table(await exportOf(test))).toEqual([["1001", [ids.a]], ["1002", []]]);
  });

  it("bleibt beim Nachfragen, wenn nur eines von zwei fehlenden bestätigt ist", async () => {
    const { exported, a, b } = await source();
    const { test } = await target(["own-a", "own-b"]);
    const before = await exportOf(test);

    const rejected = await importInto(test, exported, { media: String(a), webhooks: "" }, 409);
    expect(rejected.missing_media.map((item: Json) => item.id)).toEqual([a, b]);
    expect(await exportOf(test)).toEqual(before);

    await importInto(test, exported, { media: `${String(a)},${String(b)}`, webhooks: "" });
    expect(table(await exportOf(test))).toEqual([["1001", []], ["1002", []]]);
  });

  it("behandelt eine ID ohne Eintrag in `media` als fehlend", async () => {
    const { exported, a } = await source();
    exported.media = (exported.media as Json[]).filter((item) => item.id !== a);
    const { test, ids } = await target(["own-a", "own-b", "a", "b"]);
    expect(ids.a).toBe(a);

    expect(await importInto(test, exported, false, 409)).toMatchObject({
      missing_media: [{ id: a, name: null, kind: null, bytes: null }] });
    await importInto(test, exported, true);
    expect(table(await exportOf(test))).toEqual([["1001", [ids.b]], ["1002", [ids.b]]]);
  });

  it.each([
    ["doppelter Medien-ID", (row: Json) => { row.media_ids = [row.media_ids[0], row.media_ids[0]]; },
      "value.people[1].media_ids", "duplicate"],
    ["ungültiger Medien-ID", (row: Json) => { row.media_ids = [row.media_ids[0], "4"]; },
      "value.people[1].media_ids[1]", "reference"],
    ["unlesbarer Zeile", (row: Json) => { delete row.user_id; }, "value.people[1].user_id", "member"]
  ])("lehnt eine Tabelle mit %s ab, auch wenn fehlende Verweise bestätigt sind", async (_case, damage, field, code) => {
    const { exported } = await source();
    const rules = exported.rules as Json[];
    const index = rules.findIndex((rule) => rule.name === "Persönlich");
    damage(rules[index]!.conditions.all[0].value.people[1]);
    const { test } = await target(["own-a", "own-b", "a"]);
    const before = await exportOf(test);

    const rejected = await importInto(test, exported, true, 400);
    expect(rejected).toMatchObject({ error: "validation_failed" });
    expect(rejected.fields).toEqual([{ field: `rules[${String(index)}].conditions.all[0].${field}`, code }]);
    expect(await exportOf(test)).toEqual(before);
  });

  it("bricht mit `media_kind` ab, wenn die Zuordnung auf ein Bild führt", async () => {
    const { exported, a } = await source();
    (exported.media as Json[]).find((item) => item.id === a)!.kind = "image";
    const { test } = await target(["own-a", "own-b", "b"]);
    await test.image("a");
    const before = await exportOf(test);

    const rejected = await importInto(test, exported, true, 400);
    expect(rejected.fields).toEqual([expect.objectContaining({ code: "media_kind" })]);
    expect(rejected.fields[0].field).toMatch(/conditions\.all\[0\]\.value\.people\[0\]\.media_ids\[0\]$/u);
    expect(await exportOf(test)).toEqual(before);
  });

  it("ordnet ein Video nie einem Bild gleichen Namens zu", async () => {
    const { exported, a } = await source();
    const { test } = await target(["own-a", "own-b", "b"]);
    await test.image("a");
    expect(await importInto(test, exported, false, 409)).toMatchObject({
      missing_media: [{ id: a, name: "a", kind: "video" }] });
  });

  it("nennt ein Video aus Alert und Tabelle nur einmal", async () => {
    const test = await setupPersonalMedia();
    const video = await test.video("a");
    const alertId = await test.createAlert(mediaDocument([videoLayer(video)]));
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", [video])]);
    const exported = await exportOf(test);
    const { test: to } = await target([]);

    expect((await importInto(to, exported, false, 409)).missing_media).toEqual(
      [{ id: video, name: "a", kind: "video", bytes: 1 }]);
  });

  it("macht aus zwei Quell-Videos gleichen Namens nie eine doppelte ID", async () => {
    const test = await setupPersonalMedia();
    const videos = await twins(test, ["erstes", "zweites"]);
    await ruleWith(test, [person("1001", videos)]);
    const exported = await exportOf(test);

    const both = await target(["vorab"]);
    const matches = await twins(both.test, ["drittes", "viertes"]);
    await importInto(both.test, exported);
    expect(table(await exportOf(both.test))).toEqual([["1001", matches]]);

    const one = await target(["vorab", "gleich"]);
    expect((await importInto(one.test, exported, false, 409)).missing_media).toEqual(
      [expect.objectContaining({ id: videos[1] })]);
    await importInto(one.test, exported, true);
    expect(table(await exportOf(one.test))).toEqual([["1001", [one.ids.gleich]]]);
  });

  it("lässt Regeln ohne Tabelle wie sie sind und schreibt den Eintrag im Verlauf", async () => {
    const test = await setupPersonalMedia();
    const condition = { field: "twitch.user_id", op: "in", value: ["1001"] };
    await ruleWith(test, null, [condition]);
    const exported = await exportOf(test);
    const { test: to } = await target([]);

    expect(await importInto(to, exported)).toMatchObject({ ok: true, missing_media: [] });
    expect((await exportOf(to)).rules.find((rule: Json) => rule.name === "Persönlich").conditions.all)
      .toEqual([condition]);
    expect(await to.sql("SELECT action FROM change_entry")).toEqual([{ action: "import" }]);
  });
});
