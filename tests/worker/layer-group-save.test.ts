import { describe, expect, it } from "vitest";
import { handleRequest } from "../../src/index";
import { resolveScene, validateComposition } from "../../src/shared/compose";
import type { AlertDocument } from "../../src/shared/types";
import { addChannel, call, check, documentWith, identity, lastSeq, manageChannels, newAlert, remove, send, sql, testEnv, type Channel, type Json }
  from "./restore-fixtures";

manageChannels();

const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const shape = (id: string, z: number, more: Json = {}): Json => ({ type: "shape", id, name: id, shape: "rect", fill: { color: "#ffffff" }, border: null,
  glow: null, x: 0, y: 0, w: 50, h: 50, z, opacity: 1, enter: still, exit: still, states: ["normal"], ...more });
const documentOf = (group?: unknown): Json => ({ ...documentWith(null),
  layers: [shape("a", 0, group === undefined ? {} : { group }), shape("b", 1), shape("c", 2, group === undefined ? {} : { group })] });

const storedDoc = async (channel: Channel, name: string): Promise<unknown> =>
  JSON.parse((await sql(channel, "SELECT doc FROM alert WHERE name = ?", name))[0]!.doc as string);
const admin = (channel: Channel, path: string, body?: unknown): Promise<Response> =>
  handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), testEnv);

describe("Gruppen von Ebenen im Dokument", () => {
  it("überstehen Speichern, Duplizieren, Export, Import und Zurückholen", async () => {
    const value = documentOf("group_1");
    const channel = await addChannel();
    const created = await newAlert(channel, "Gruppe");
    const alert = await call(channel, "PUT", `/alerts/${String(created.id)}`, { name: "Gruppe", doc: value, ...identity(created) });
    expect(alert.doc).toEqual(value);
    expect(await storedDoc(channel, "Gruppe")).toEqual(value);
    // „Duplizieren“ in der Galerie legt einen Alert mit demselben Dokument an.
    await call(channel, "POST", "/alerts", { name: "Gruppe Kopie", doc: alert.doc, expected_revision: 0 });
    expect(await storedDoc(channel, "Gruppe Kopie")).toEqual(value);

    const file = await (await admin(channel, "/export")).json() as Json;
    expect((file.alerts as Json[]).find((item) => item.name === "Gruppe")!.doc).toEqual(value);
    const other = await addChannel();
    const imported = await admin(other, "/import", file);
    expect(imported.status, await imported.text()).toBe(200);
    expect(await storedDoc(other, "Gruppe")).toEqual(value);

    // Zurückholen einer älteren Fassung und eines gelöschten Alerts.
    const ungrouped = await call(channel, "PUT", `/alerts/${String(created.id)}`, { name: "Gruppe", doc: documentOf(), ...identity(alert) });
    expect(await storedDoc(channel, "Gruppe")).toEqual(documentOf());
    const changed = await lastSeq(channel);
    const before = await check(channel, [changed]);
    expect(await call(channel, "POST", "/changes/restore", { seqs: [changed], plan_id: before.plan_id })).toMatchObject({ restored: 1 });
    expect(await storedDoc(channel, "Gruppe")).toEqual(value);
    expect(ungrouped.revision).toBeGreaterThan(alert.revision as number);

    const { alerts } = await call(channel, "GET", "/alerts");
    const seq = await remove(channel, "/alerts", (alerts as Json[]).find((item) => item.name === "Gruppe")!);
    const { plan_id } = await check(channel, [seq]);
    expect(await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id })).toMatchObject({ restored: 1 });
    expect(await storedDoc(channel, "Gruppe")).toEqual(value);
  });

  it("brauchen eine kurze Kennung", async () => {
    for (const group of ["", "Groß", "zu_lange_kennung", 7, null]) {
      expect(validateComposition(documentOf(group)).errors, String(group)).toEqual([
        { path: "layers[0].group", code: "group" }, { path: "layers[2].group", code: "group" }]);
    }
    expect(validateComposition(documentOf()).valid).toBe(true);
    const channel = await addChannel();
    expect((await send(channel, "POST", "/alerts", { name: "Falsch", doc: documentOf(7), expected_revision: 0 })).status).toBe(400);
  });

  it("stehen nicht in der Szene", () => {
    const scene = (doc: Json) => resolveScene(doc as AlertDocument, "normal", { type: "channel.raid", placeholders: { name: "Alex" } });
    expect(scene(documentOf("group_1"))).toEqual(scene(documentOf()));
    expect(JSON.stringify(scene(documentOf("group_1")))).not.toContain("group_1");
  });
});
