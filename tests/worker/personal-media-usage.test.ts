import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { ruleReferences } from "../../src/channel/changes/references";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { actorHeaders } from "./actor";
import { cleanupPersonalMedia, imageLayer, mediaDocument, person, personalAlert, setupPersonalMedia, videoLayer,
  type PersonalMediaFixture } from "./personal-media-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

afterEach(cleanupPersonalMedia);

const api = (test: PersonalMediaFixture, method: string, path: string, body: unknown = {}): Promise<Response> =>
  test.instance.fetch(new Request(`https://channel.internal${path}`, { method,
    headers: { ...actorHeaders(), "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }) }));

const QUIET = [{ type: "ignore" }];

const table = (people: unknown[]) => ({ field: "twitch.user_id", op: "personal_media", value: { people } });

const ruleBody = (conditions: unknown[], patch: Json = {}): Json => ({ event_type: "alertwerk.sub", name: "Persönlich",
  enabled: true, priority: 0, conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0,
  cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: QUIET }], expected_revision: 0, ...patch });

const storedRule = async (test: PersonalMediaFixture, id: number): Promise<Json> =>
  ((await (await api(test, "GET", "/rules")).json() as Json).rules as Json[]).find((rule) => rule.id === id)!;

const identity = (rule: Json): Json => ({ expected_revision: rule.revision, expected_record_id: rule.record_id });

async function usedBy(test: PersonalMediaFixture, mediaId: number): Promise<Json[]> {
  const { media } = await (await api(test, "GET", "/media")).json() as { media: Json[] };
  return media.find((item) => item.id === mediaId)!.used_by as Json[];
}

async function expectRefused(response: Response, field: string, code: string): Promise<void> {
  expect([response.status, await response.json()]).toEqual([400, { error: "validation_failed", fields: [{ field, code }] }]);
}

describe("Personentabelle speichern", () => {
  it.each([
    ["eine unbekannte ID", "media_reference"],
    ["ein Video im Papierkorb", "media_reference"],
    ["ein Bild", "media_kind"],
    ["einen Ton", "media_kind"]
  ])("lehnt %s bei POST, PUT und in der Vorschau mit Pfad ab", async (name, code) => {
    const test = await setupPersonalMedia();
    const good = await test.video("a");
    let bad = 4_711;
    if (name === "ein Video im Papierkorb") { bad = await test.video("b"); await test.trash(bad); }
    if (name === "ein Bild") bad = await test.image("bild");
    if (name === "einen Ton") {
      bad = await test.image("ton");
      await test.sql("UPDATE media SET kind = 'audio', mime = 'audio/mpeg' WHERE id = ?", bad);
    }
    const draft = ruleBody([{ field: "twitch.tier", op: "eq", value: "1000" },
      table([person("1001", [good]), person("1002", [good, bad])])]);
    const field = "conditions.all[1].value.people[1].media_ids[1]";

    await expectRefused(await api(test, "POST", "/rules", draft), field, code);
    const id = await test.addRule(QUIET, [person("1001", [good])]);
    const rule = await storedRule(test, id);
    await expectRefused(await api(test, "PUT", `/rules/${String(id)}`, { ...draft, ...identity(rule) }), field, code);
    await expectRefused(await api(test, "POST", "/rules/preview", { draft }), field, code);
    await expectRefused(await api(test, "POST", `/rules/${String(id)}/preview`, { draft }), field, code);
    expect(await storedRule(test, id)).toEqual(rule);
  });

  it("antwortet auf eine Regel über 64 KiB mit body_too_large", async () => {
    const test = await setupPersonalMedia();
    const response = await api(test, "POST", "/rules", ruleBody([], { text_override: "x".repeat(70_000) }));
    expect([response.status, await response.json()]).toEqual([413, { error: "body_too_large" }]);
  });
});

describe("zugeordnetes Video löschen", () => {
  const remove = (test: PersonalMediaFixture, id: number): Promise<Response> => api(test, "DELETE", `/media/${String(id)}`);

  it("antwortet 409 mit der Regel, bis die Zeile entfernt oder die Regel gelöscht ist", async () => {
    const test = await setupPersonalMedia();
    const [first, second] = [await test.video("a"), await test.video("b")];
    const id = await test.addRule(QUIET, [person("1001", [first]), person("1002", [second])]);

    const refused = await remove(test, first);
    expect([refused.status, await refused.json()]).toEqual([409,
      { error: "in_use", used_by: [{ kind: "rule", id, name: "Persönlich", people: ["Person_1001"] }] }]);

    await test.request(`/rules/${String(id)}`, "PUT", ruleBody([table([person("1002", [second])])],
      identity(await storedRule(test, id))), 200);
    expect((await remove(test, first)).status).toBe(204);
    expect((await remove(test, second)).status).toBe(409);

    expect((await api(test, "DELETE", `/rules/${String(id)}`, identity(await storedRule(test, id)))).status).toBe(204);
    expect((await remove(test, second)).status).toBe(204);
  });

  it("behält die Zuordnung, wenn die Datei ersetzt wird", async () => {
    const testEnv = env as unknown as WorkerEnvironment;
    const login = "video_person";
    const test = await setupPersonalMedia({ activate: async (channelId) => {
      const directory = env.DIRECTORY.getByName("directory") as unknown as {
        touchUser(userId: string, login: string): Promise<unknown>;
        addChannel(input: Json): Promise<unknown>;
        storeIdentityToken(userId: string, token: string, validatedAt: number): Promise<unknown>;
      };
      await directory.touchUser(channelId, login);
      await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
      await directory.storeIdentityToken(channelId, "fixture-identity-token", Date.now());
      expect((await activateChannel(testEnv, channelId)).ok).toBe(true);
    } });
    const media = await test.video("a");
    const id = await test.addRule(QUIET, [person("1001", [media])]);
    const before = await storedRule(test, id);
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: test.channelId, login, epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);

    const replaced = await handleRequest(new Request(
      `https://alertwerk.test/api/c/${test.channelId}/media/${String(media)}/file`, { method: "POST", body: bytes,
        headers: { cookie, origin: "https://alertwerk.test", "content-type": "video/webm",
          "content-length": String(bytes.byteLength), "x-aw-name": "neu", "x-aw-duration-ms": "4000" } }), testEnv);

    expect(replaced.status, await replaced.clone().text()).toBe(200);
    expect((await replaced.json() as Json).used_by).toEqual(
      [{ kind: "rule", id, name: "Persönlich", people: ["Person_1001"] }]);
    expect(await storedRule(test, id)).toEqual(before);
    await (env.DIRECTORY.getByName("directory") as unknown as { setStatus(id: string, status: string): Promise<unknown> })
      .setStatus(test.channelId, "suspended");
  });
});

describe("Benutzt von", () => {
  it("nennt jede Regel einmal mit ihren Personen, neben dem Alert", async () => {
    const test = await setupPersonalMedia();
    const shared = await test.video("a");
    const other = await test.video("b");
    const alertId = await test.createAlert(mediaDocument([videoLayer(shared)]));
    const first = await test.addRule(QUIET, [person("2002", [shared]), person("1001", [other]), person("3003", [shared])]);
    const second = await test.addRule(QUIET, [person("1001", [shared, other])], { name: "Zweite" });
    await test.addRule([{ type: "alert", alert_id: alertId }], null, { name: "Ohne Tabelle" });

    const uses = await usedBy(test, shared);

    expect(uses.filter((use) => use.kind === "rule").sort((a, b) => a.id - b.id)).toEqual([
      { kind: "rule", id: first, name: "Persönlich", people: ["Person_2002", "Person_3003"] },
      { kind: "rule", id: second, name: "Zweite", people: ["Person_1001"] }
    ]);
    expect(uses.filter((use) => use.kind === "alert")).toEqual([expect.objectContaining({ id: alertId })]);
  });

  it("lässt sich von unlesbaren Bedingungen nicht stören", async () => {
    const test = await setupPersonalMedia();
    const media = await test.video("a");
    const good = await test.addRule(QUIET, [person("1001", [media])]);
    for (const conditions of ["kaputt", "{}", '{"v":1,"all":[null,{"op":"personal_media"}]}',
      '{"v":1,"all":[{"op":"personal_media","value":{"people":[null,{"user_id":"x","media_ids":[1]}]}}]}']) {
      const id = await test.addRule(QUIET, null, { name: "Kaputt" });
      await test.sql("UPDATE rule SET conditions = ? WHERE id = ?", conditions, id);
    }

    expect(await usedBy(test, media)).toEqual([{ kind: "rule", id: good, name: "Persönlich", people: ["Person_1001"] }]);
  });
});

describe("Verlauf", () => {
  it("zählt die Videos der Tabelle als Verweise auf Medien", () => {
    const counts = ruleReferences({ always_actions: [], choices: [],
      conditions: { v: 1, all: [table([person("1001", [3, 4]), person("1002", [3])])] } });
    expect(counts?.get("media")).toEqual(new Map([[3, 2], [4, 1]]));
  });

  it("sperrt auf neueren Kanaldaten das Entfernen eines Videos, nicht das Ergänzen", async () => {
    const test = await setupPersonalMedia();
    const [first, second, third] = [await test.video("a"), await test.video("b"), await test.video("c")];
    const id = await test.addRule(QUIET, [person("1001", [first, second])]);
    const put = async (media: number[]): Promise<Response> => api(test, "PUT", `/rules/${String(id)}`,
      ruleBody([table([person("1001", media)])], identity(await storedRule(test, id))));
    const setVersion = (version: number): Promise<unknown> =>
      test.sql("UPDATE kv SET value = ? WHERE key = 'schema_version'", String(version));
    await setVersion(SCHEMA_VERSION + 1);

    const refused = await put([first]);
    expect([refused.status, await refused.json()]).toEqual([503, { error: "delete_locked" }]);
    expect((await put([first, second, third])).status).toBe(200);
    await setVersion(SCHEMA_VERSION);
  });
});

describe("Event-Log", () => {
  const detail = async (test: PersonalMediaFixture, id: string): Promise<Json> =>
    await (await api(test, "GET", `/events/${String((await test.row(id)).seq)}`)).json() as Json;
  const summary = async (test: PersonalMediaFixture, id: string): Promise<string> => {
    const { events } = await (await api(test, "GET", "/events")).json() as { events: Json[] };
    return events.find((event) => event.message_id === id)!.summary as string;
  };

  it("nennt das persönliche Video im Detail und in der Zusammenfassung", async () => {
    const test = await setupPersonalMedia();
    await personalAlert(test);
    await test.play("sub-personal");

    const { playback } = await detail(test, "sub-personal");

    expect(playback.media_choice).toMatchObject({ kind: "video", personal: true });
    expect(playback).not.toHaveProperty("personal_media_issue");
    expect(await summary(test, "sub-personal")).toContain(playback.media_choice.name as string);
  });

  it.each(["no_layer", "no_video"])("nennt den Grund %s", async (issue) => {
    const test = await setupPersonalMedia();
    const video = await test.video("a");
    const layer = issue === "no_layer" ? imageLayer(await test.image("bild")) : videoLayer(await test.video("own"));
    const alertId = await test.createAlert(mediaDocument([layer]));
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", issue === "no_video" ? [] : [video])]);
    await test.play("sub-issue");

    const { playback } = await detail(test, "sub-issue");

    expect(playback).toMatchObject({ media_choice: null, personal_media_issue: issue });
  });

});
