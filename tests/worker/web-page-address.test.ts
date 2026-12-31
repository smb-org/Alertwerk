import { env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { widgetInFirstScene } from "./first-scene";
import {
  addChannel, addManager, call, check, codes, element, identity, lastSeq, manageChannels, remove, send, sql, type Channel, type Json
} from "./restore-fixtures";
import { changeWidget, exported, exportOf, importInto, newWidget, openPage, PLACE, placeWidget, putWidgetInScene, show, widgets } from "./widget-fixtures";

// Die Adresse einer fremden Seite: speichern, ohne sie zu verraten.

manageChannels();

const SECRET = "geheimwort";
const HOST = "widget.example";
const ADDRESS = `https://${HOST}/${SECRET}/overlay?k=eins#zwei`;
const OTHER = `https://anders.example/${SECRET}`;

const create = async (channel: Channel, more: Json = {}): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "web_page", name: "Seite", ...more }));
const addressesOf = async (channel: Channel): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT value FROM kv WHERE key = 'widget_addresses'"))[0]?.value as string | undefined ?? "{}") as Json;
const listed = async (channel: Channel): Promise<Json> => (await widgets(channel))[0]!;
const restart = (channel: Channel): Promise<void> => evictDurableObject(env.CHANNEL.getByName(channel.id));
/** Der Eintrag im Verlauf zur letzten Änderung, wie das Dashboard ihn bekommt. */
const lastEntry = async (channel: Channel): Promise<Json> => call(channel, "GET", `/changes/${String(await lastSeq(channel))}`);
const lastSummary = async (channel: Channel): Promise<Json> => ((await lastEntry(channel)).elements as Json[])[0]!.summary as Json;
async function answerOf(response: Promise<Response>): Promise<[number, Json]> {
  const { status, body } = await response.then(async (got) => ({ status: got.status, body: await got.json() as Json }));
  return [status, body];
}
const refusedAddress = (code: string): [number, Json] => [400, { error: "validation_failed", fields: [{ field: "address", code }] }];

describe("die Adresse", () => {
  it("steht nirgends außer in kv", async () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    const channel = await addChannel();
    const answers: string[] = [];
    const ask = async (method: string, path: string, body?: unknown, status = 200): Promise<Json> => {
      const response = await send(channel, method, path, body);
      const text = await response.text();
      expect(response.status, `${method} ${path}: ${text}`).toBe(status);
      answers.push(text);
      return text ? JSON.parse(text) as Json : {};
    };
    const made = await ask("POST", "/widgets", { kind: "web_page", name: "Seite", address: ADDRESS }, 201);
    await widgetInFirstScene(channel.id, made);
    const path = `/widgets/${String(made.id)}`;
    const renamed = await ask("PUT", path, { name: "Neu", ...identity(made) });
    const sized = await ask("PUT", path, { address: `${ADDRESS}drei`, settings: { w: 400, h: 300 }, ...identity(renamed) });
    const changeSeq = await lastSeq(channel);
    await ask("POST", `${path}/show`, {}, 204);
    await ask("GET", "/widgets");
    // Fehler: jeder Code, ein Konflikt, eine andere Art und ein unbekannter Schlüssel daneben.
    for (const address of [`http://${HOST}/${SECRET}`, `https://${SECRET}`.repeat(200), `https://${SECRET}:${SECRET}@${HOST}/`,
      `https://alertwerk.test/${SECRET}`, `https://topfi.example/${SECRET}`, `https://[${SECRET}`, [SECRET], { [SECRET]: SECRET }]) {
      await ask("PUT", path, { address, ...identity(sized) }, 400);
      await ask("POST", "/widgets", { kind: "web_page", name: "Zweite", address }, 400);
    }
    await ask("PUT", path, { address: OTHER, ...identity(made) }, 409);
    await ask("POST", "/widgets", { kind: "text_image", name: "Banner", address: ADDRESS }, 400);
    await ask("PUT", path, { address: ADDRESS, url: ADDRESS, ...identity(sized) }, 400);
    // Ein Eintrag im Verlauf, der sich nicht schreiben lässt.
    await sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
    await ask("PUT", path, { address: OTHER, ...identity(sized) }, 500);
    await sql(channel, "DROP TRIGGER abbruch");
    expect((await addressesOf(channel))[made.record_id as string]).toEqual({ address: `${ADDRESS}drei`, revision: sized.revision });

    const plan = await ask("POST", "/changes/restore/plan", { seqs: [changeSeq] });
    await ask("POST", "/changes/restore", { seqs: [changeSeq], plan_id: plan.plan_id });
    // Gegenprobe: In kv steht sie, und nur unter diesem Schlüssel.
    expect(await sql(channel, "SELECT key FROM kv WHERE value LIKE ?", `%${SECRET}%`)).toEqual([{ key: "widget_addresses" }]);
    answers.push(JSON.stringify(await exportOf(channel)));
    const file = { ...await exportOf(channel), widgets: [exported({ kind: "web_page", settings: { w: 400, h: 300 }, address: ADDRESS })] };
    const refused = await importInto(channel, file);
    expect(refused).toMatchObject({ status: 400, body: { fields: [{ field: "widgets[0].address", code: "unknown_key" }] } });
    answers.push(JSON.stringify(refused));

    await ask("DELETE", path, identity(await listed(channel)), 204);
    const deletion = await lastSeq(channel);
    const back = await ask("POST", "/changes/restore/plan", { seqs: [deletion] });
    await ask("POST", "/changes/restore", { seqs: [deletion], plan_id: back.plan_id });
    const { entries } = await ask("GET", "/changes");
    expect((entries as Json[]).length).toBeGreaterThanOrEqual(6);
    for (const { seq } of entries as Json[]) await ask("GET", `/changes/${String(seq)}`);

    for (const answer of answers) expect(answer).not.toContain(SECRET);
    for (const table of ["change_entry", "change_element", "widget", "widget_live", "kv"]) {
      expect(JSON.stringify(await sql(channel, `SELECT * FROM ${table}`)), table).not.toContain(SECRET);
    }
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls.map((values) => values.map(String))))).not.toContain(SECRET);
  });

  it("nennt der Server nur mit ihrem Host und der Revision, mit der sie zuletzt anders wurde", async () => {
    const channel = await addChannel();
    const empty = await create(channel);
    expect(empty).toMatchObject({ address_host: null, address_revision: null, overlay_denied: false });
    const first = await changeWidget(channel, empty, { address: `https://${HOST}:8443/eins` });
    expect(first).toMatchObject({ address_host: `${HOST}:8443`, address_revision: first.revision });
    expect(first.revision).toBe(Number(empty.revision) + 1);
    const second = await changeWidget(channel, first, { address: `https://${HOST}:8443/zwei` });
    expect(second).toMatchObject({ address_host: `${HOST}:8443`, address_revision: Number(first.revision) + 1 });

    const same = await changeWidget(channel, second, { address: `https://${HOST.toUpperCase()}:8443/zwei` });
    const named = await changeWidget(channel, same, { name: "Neu" });
    expect(await putWidgetInScene(channel, named, "main", { x: { from: 3, to: 20 } })).toEqual({ status: 204, body: null });
    const now = await listed(channel);
    expect(now).toMatchObject({ address_host: `${HOST}:8443`, address_revision: second.address_revision, name: "Neu" });
    expect(now.revision).toBe(Number(second.revision) + 3);

    await newWidget(channel);
    expect((await widgets(channel))[1]).toMatchObject({ kind: "hot_words", address_host: null, address_revision: null, overlay_denied: false });
  });

  it("gehört schon zum Anlegen, wenn sie dabei ist", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    expect(made).toMatchObject({ address_host: HOST, address_revision: made.revision });
    expect(await addressesOf(channel)).toEqual({ [made.record_id as string]: { address: ADDRESS, revision: made.revision } });
    expect(await lastSummary(channel)).toEqual({ address_host: HOST, address_host_before: null });
  });

  it("bleibt stehen, wenn sie fehlt, und lässt sich nicht leeren", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    const sized = await changeWidget(channel, made, { settings: { w: 300, h: 200 } });
    for (const address of [null, "", 7, false, {}]) {
      expect(await answerOf(send(channel, "PUT", `/widgets/${String(made.id)}`, { address, ...identity(sized) }))).toEqual(refusedAddress("url"));
    }
    expect(await addressesOf(channel)).toEqual({ [made.record_id as string]: { address: ADDRESS, revision: made.revision } });
  });

  it("gibt es nur bei dieser Art", async () => {
    const channel = await addChannel();
    const banner = await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner" });
    expect(await answerOf(send(channel, "PUT", `/widgets/${String(banner.id)}`, { address: ADDRESS, ...identity(banner) })))
      .toEqual(refusedAddress("unknown_key"));
    expect(await answerOf(send(channel, "POST", "/widgets", { kind: "text_image", name: "Zwei", address: null })))
      .toEqual(refusedAddress("unknown_key"));
    expect(await widgets(channel)).toEqual([banner]);
  });
});

describe("abgelehnt", () => {
  it("wird jede Adresse, die der Vertrag ausschließt, und die alte bleibt", async () => {
    const channel = await addChannel();
    await channel.rpc.setActionEnvironmentForTest!({ PUBLIC_BASE_URL: "https://eigen.example",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example, https://zweites.example:443,kaputt" });
    const made = await create(channel, { address: ADDRESS });
    const cases: Array<[string, string]> = [
      [`http://${HOST}/`, "url"], ["javascript:alert(1)", "url"], ["data:text/html,hallo", "url"], [HOST, "url"],
      [`https://${HOST}/${"a".repeat(2_048)}`, "length"], [`https://name@${HOST}/`, "credentials"], [`https://:wort@${HOST}/`, "credentials"],
      ["https://eigen.example/o/link", "own_host"], ["https://EIGEN.example.:8443/", "own_host"],
      ["https://topfi.example/seite", "topfi_origin"], ["https://TOPFI.example:443/", "topfi_origin"],
      ["https://topfi.example./seite", "topfi_origin"], ["https://zweites.example", "topfi_origin"]
    ];
    for (const [address, code] of cases) {
      expect(await answerOf(send(channel, "PUT", `/widgets/${String(made.id)}`, { address, ...identity(made) })), address).toEqual(refusedAddress(code));
      expect(await answerOf(send(channel, "POST", "/widgets", { kind: "web_page", name: "Zweite", address })), address).toEqual(refusedAddress(code));
    }
    expect(await widgets(channel)).toEqual([made]);
    expect((await addressesOf(channel))[made.record_id as string]).toEqual({ address: ADDRESS, revision: made.revision });
    // Eine andere Herkunft auf demselben Host ist nicht die von Topfi, und den Host der Tests kennt dieser Kanal nicht.
    for (const address of ["https://topfi.example:8443/", "https://alertwerk.test/", "https://nicht-topfi.example/"]) {
      const { revision, record_id } = await listed(channel);
      expect((await send(channel, "PUT", `/widgets/${String(made.id)}`, { address, ...identity({ revision, record_id }) })).status, address).toBe(200);
    }
  });

  it("wird das elfte Widget der Art", async () => {
    const channel = await addChannel();
    for (let index = 1; index <= 10; index += 1) await create(channel, { name: `Seite ${String(index)}` });
    expect(await answerOf(send(channel, "POST", "/widgets", { kind: "web_page", name: "Elf", address: ADDRESS })))
      .toEqual([409, { error: "widget_kind_limit" }]);
    expect(await addressesOf(channel)).toEqual({});
  });
});

describe("einblenden", () => {
  it("lässt sich nichts ohne Adresse, und eine Szene speichert dann gar nichts", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    expect(await answerOf(send(channel, "POST", `/widgets/${String(made.id)}/show`))).toEqual([409, { error: "widget_empty" }]);
    const seq = await lastSeq(channel);
    expect(await putWidgetInScene(channel, made, "main", { x: { from: 3, to: 20 }, shown: true }))
      .toEqual({ status: 409, body: { error: "widget_empty", kind: "widget", id: made.id } });
    expect(await widgets(channel)).toEqual([made]);
    expect(await lastSeq(channel)).toBe(seq);

    const ready = await changeWidget(channel, made, { address: ADDRESS });
    expect(await putWidgetInScene(channel, ready, "main", { x: { from: 3, to: 20 }, shown: true })).toEqual({ status: 204, body: null });
    expect(await listed(channel)).toMatchObject({ shown_in: ["main"], place: { x: 20 } });
  });

  it("lässt sich nichts, dessen Host inzwischen gesperrt ist, bis er wieder frei ist", async () => {
    const channel = await addChannel();
    const block = async (origins: string): Promise<void> => { await channel.rpc.setActionEnvironmentForTest!({ TOPFI_ALLOWED_ORIGINS: origins }); };
    const made = await create(channel, { address: ADDRESS });
    const stored = await addressesOf(channel);
    await block(`https://${HOST}`);
    // Gesperrt heißt: Die Revision steht da, der Host fehlt.
    expect(made.address_revision).toBe(made.revision);
    expect(await listed(channel)).toEqual({ ...made, address_host: null });
    expect(await answerOf(send(channel, "POST", `/widgets/${String(made.id)}/show`))).toEqual([409, { error: "widget_empty" }]);
    expect(await putWidgetInScene(channel, made, "main", { x: { from: 3, to: 20 }, shown: true }))
      .toEqual({ status: 409, body: { error: "widget_empty", kind: "widget", id: made.id } });
    expect(await addressesOf(channel)).toEqual(stored);

    await block("");
    expect(await listed(channel)).toEqual(made);
    expect((await send(channel, "POST", `/widgets/${String(made.id)}/show`)).status).toBe(204);

    // Die gesperrte Adresse bleibt die, die im Verlauf als „vorher“ steht.
    await block(`https://${HOST}`);
    const changed = await changeWidget(channel, await listed(channel), { address: OTHER });
    expect(changed).toMatchObject({ address_host: "anders.example", address_revision: changed.revision });
    expect(await lastSummary(channel)).toEqual({ fields: ["address"], address_host: "anders.example", address_host_before: HOST });
  });

  it("ersetzt eine gesperrte Adresse, und bis dahin bekommt keine Seite sie", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    await show(channel, made);
    const news = await openPage(channel, ["widgets", "web_page"]);
    await channel.rpc.setActionEnvironmentForTest!({ TOPFI_ALLOWED_ORIGINS: `https://${HOST}` });
    await changeWidget(channel, await listed(channel), { settings: { w: 100, h: 100 } });
    const told = await news();
    expect(told).not.toEqual([]);
    expect(JSON.stringify(told)).not.toContain(SECRET);

    const blocked = await listed(channel);
    expect(blocked).toMatchObject({ address_host: null, address_revision: made.address_revision });
    const changed = await changeWidget(channel, blocked, { address: OTHER });
    expect(changed).toMatchObject({ address_host: "anders.example", address_revision: changed.revision });
  });

  it("und eine neue Adresse erfahren die offenen Seiten sofort", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    await show(channel, made);
    const news = await openPage(channel, ["widgets", "web_page"]);
    await changeWidget(channel, await listed(channel), { address: OTHER });
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ id: made.id, kind: "web_page", data: { address: OTHER } }] }]);
  });
});

describe("der Verlauf", () => {
  it("nennt Person und Host, und dieselbe Adresse ist keine Änderung", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    let widget = await create(channel);
    expect(await lastSummary(channel)).toEqual({});
    const put = async (patch: Json): Promise<Json> => {
      widget = await call(channel, "PUT", `/widgets/${String(widget.id)}`, { ...patch, ...identity(widget) }, manager);
      return lastEntry(channel);
    };
    const summary = (entry: Json): Json => (entry.elements as Json[])[0]!.summary as Json;
    const first = await put({ address: ADDRESS });
    expect(first).toMatchObject({ action: "update", actor: { id: manager.id, login: manager.login, role: "manager" } });
    expect(summary(first)).toEqual({ fields: ["address"], address_host: HOST, address_host_before: null });
    expect(summary(await put({ address: ADDRESS }))).toEqual({ fields: [] });
    expect(summary(await put({ address: `${ADDRESS}drei` }))).toEqual({ fields: ["address"], address_host: HOST, address_host_before: HOST });
    expect(summary(await put({ address: OTHER, name: "Neu", settings: { w: 100, h: 100 } })))
      .toEqual({ fields: ["address", "name", "settings"], name: "Neu", address_host: "anders.example", address_host_before: HOST });
    await remove(channel, "/widgets", widget);
    expect(await lastSummary(channel)).toEqual({});
  });
});

describe("Adressen ohne Widget", () => {
  const ORPHAN = { verwaist: { address: OTHER, revision: 1 } };
  const put = (channel: Channel, value: unknown): Promise<Json[]> => sql(channel,
    "INSERT OR REPLACE INTO kv (key, value) VALUES ('widget_addresses', ?)", typeof value === "string" ? value : JSON.stringify(value));

  it("verschwinden beim nächsten Start, die eines Widgets bleibt", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    const known = await addressesOf(channel);
    await put(channel, { ...ORPHAN, ...known });
    await restart(channel);
    expect(await widgets(channel)).toEqual([made]);
    expect(await addressesOf(channel)).toEqual(known);
  });

  it("verschwinden beim nächsten Schreiben, auch beim Löschen eines anderen Widgets", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    await put(channel, ORPHAN);
    const changed = await changeWidget(channel, made, { address: ADDRESS });
    expect(await addressesOf(channel)).toEqual({ [made.record_id as string]: { address: ADDRESS, revision: changed.revision } });
    await put(channel, { ...ORPHAN, ...await addressesOf(channel) });
    await remove(channel, "/widgets", await newWidget(channel));
    expect(Object.keys(await addressesOf(channel))).toEqual([made.record_id]);
  });

  it("gibt es auch nicht für eine Art, die keine hat", async () => {
    const channel = await addChannel();
    const words = await newWidget(channel);
    await put(channel, { [words.record_id as string]: { address: OTHER, revision: 1 } });
    await restart(channel);
    expect((await widgets(channel))[0]).toMatchObject({ address_host: null });
    expect(await addressesOf(channel)).toEqual({});
  });

  it("und Unlesbares gilt als keine", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    const id = made.record_id as string;
    for (const broken of ["{", "[]", { [id]: OTHER }, { [id]: { address: "kaputt", revision: 1 } }, { [id]: { address: OTHER } }]) {
      await put(channel, broken);
      await restart(channel);
      expect(await widgets(channel), JSON.stringify(broken)).toEqual([made]);
    }
    expect(await changeWidget(channel, made, { address: ADDRESS })).toMatchObject({ address_host: HOST });
  });
});

describe("zurückholen", () => {
  const plan = async (channel: Channel, seq: number, widget: Json): Promise<{ applicable: boolean; status: string; codes: string[]; id: string }> => {
    const found = await check(channel, [seq]);
    const item = element(found, widget.record_id as string);
    return { applicable: found.applicable as boolean, status: item.status as string, codes: codes(item), id: found.plan_id as string };
  };

  it("geht nicht, wenn nur die Adresse anders ist", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    const changed = await changeWidget(channel, made, { address: OTHER });
    const seq = await lastSeq(channel);
    const found = await plan(channel, seq, made);
    expect(found).toMatchObject({ applicable: false, status: "impossible", codes: ["address_kept"] });
    expect(await answerOf(send(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: found.id }))).toEqual([409, { error: "restore_not_applicable" }]);
    expect(await widgets(channel)).toEqual([changed]);
    expect(await lastSeq(channel)).toBe(seq);
  });

  it("eines reinen Adress-Eintrags nimmt nichts zurück, was seither geändert wurde", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    const addressed = await changeWidget(channel, made, { address: ADDRESS });
    const first = await lastSeq(channel);
    const readdressed = await changeWidget(channel, addressed, { address: OTHER });
    const second = await lastSeq(channel);
    const renamed = await changeWidget(channel, readdressed, { name: "Neu", settings: { w: 300, h: 200 } });
    await placeWidget(channel, renamed, "main", PLACE);
    const before = await widgets(channel);
    const seq = await lastSeq(channel);
    // Ein Eintrag allein und beide Adress-Einträge zusammen.
    for (const seqs of [[first], [second], [first, second]]) {
      const found = await check(channel, seqs);
      const item = element(found, made.record_id as string);
      expect([found.applicable, item.status, codes(item)], JSON.stringify(seqs)).toEqual([false, "impossible", ["address_kept"]]);
      expect(await answerOf(send(channel, "POST", "/changes/restore", { seqs, plan_id: found.plan_id })))
        .toEqual([409, { error: "restore_not_applicable" }]);
    }
    expect(await widgets(channel)).toEqual(before);
    expect(await lastSeq(channel)).toBe(seq);
  });

  it("eines reinen Adress-Eintrags geht auch mit einem Eintrag nicht, der nichts geändert hat", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    const addressed = await changeWidget(channel, made, { address: ADDRESS });
    const first = await lastSeq(channel);
    const same = await changeWidget(channel, addressed, { address: ADDRESS });
    const noop = await lastSeq(channel);
    await changeWidget(channel, same, { name: "Neu" });
    const found = await check(channel, [first, noop]);
    const item = element(found, made.record_id as string);
    expect([found.applicable, item.status, codes(item)]).toEqual([false, "impossible", ["address_kept"]]);
  });

  it("eines reinen Adress-Eintrags legt ein gelöschtes Widget nicht an, erst mit dem Löschen", async () => {
    const channel = await addChannel();
    const made = await create(channel);
    await changeWidget(channel, made, { address: ADDRESS });
    const addressed = await lastSeq(channel);
    const deletion = await remove(channel, "/widgets", await listed(channel));
    const alone = await check(channel, [addressed]);
    const item = element(alone, made.record_id as string);
    expect([alone.applicable, item.status, codes(item)]).toEqual([false, "impossible", ["not_restorable"]]);
    expect(await answerOf(send(channel, "POST", "/changes/restore", { seqs: [addressed], plan_id: alone.plan_id })))
      .toEqual([409, { error: "restore_not_applicable" }]);
    expect(await widgets(channel)).toEqual([]);

    const both = await check(channel, [addressed, deletion]);
    expect([both.applicable, codes(element(both, made.record_id as string))]).toEqual([true, ["address_missing"]]);
  });

  it("bringt die Größe zurück und lässt die heutige Adresse stehen", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    const changed = await changeWidget(channel, made, { address: OTHER, settings: { w: 300, h: 200 } });
    const seq = await lastSeq(channel);
    const found = await plan(channel, seq, made);
    expect(found).toMatchObject({ applicable: true, status: "limited", codes: ["address_kept"] });
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: found.id });
    expect(await listed(channel)).toEqual({ ...changed, settings: made.settings, content_print: made.content_print,
      revision: Number(changed.revision) + 1 });
    expect((await addressesOf(channel))[made.record_id as string]).toEqual({ address: OTHER, revision: changed.revision });
    // Jetzt ist sonst alles wie davor.
    expect(await plan(channel, seq, made)).toMatchObject({ applicable: false, status: "impossible", codes: ["address_kept"] });
  });

  it("einer anderen Größe ist vollständig, auch wenn die Adresse seither neu ist", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    const sized = await changeWidget(channel, made, { settings: { w: 300, h: 200 } });
    const seq = await lastSeq(channel);
    await changeWidget(channel, sized, { address: OTHER });
    expect(await plan(channel, seq, made)).toMatchObject({ applicable: true, status: "full", codes: [] });
  });

  it("eines gelöschten Widgets kommt ohne Adresse, auch wenn noch eine herumliegt", async () => {
    const channel = await addChannel();
    const made = await create(channel, { address: ADDRESS });
    await show(channel, made);
    const kept = await addressesOf(channel);
    const seq = await remove(channel, "/widgets", made);
    expect(await addressesOf(channel)).toEqual({});
    await sql(channel, "UPDATE kv SET value = ? WHERE key = 'widget_addresses'", JSON.stringify(kept));
    const found = await plan(channel, seq, made);
    expect(found).toMatchObject({ applicable: true, status: "limited", codes: ["address_missing"] });
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: found.id });
    expect(await addressesOf(channel)).toEqual({});
    expect(await listed(channel)).toMatchObject({ record_id: made.record_id, address_host: null, address_revision: null, live: null });
    expect((await send(channel, "POST", `/widgets/${String(made.id)}/show`)).status).toBe(409);
  });
});
