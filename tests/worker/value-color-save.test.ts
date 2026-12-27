import { describe, expect, it } from "vitest";
import { handleRequest } from "../../src/index";
import { addChannel, call, check, documentWith, identity, manageChannels, newAlert, remove, sql, testEnv, type Channel,
  type Json } from "./restore-fixtures";

manageChannels();

const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const value: Json = { ...documentWith(null), layers: [{ type: "text", id: "text", name: "Text", text: "{name} ist da", role: "main",
  font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", value_color: "#e9a23b", stroke: null, shadow: null,
  align: "left", valign: "top", max_lines: 2, bg: null, x: 0, y: 0, w: 50, h: 50, z: 2, opacity: 1, enter: still, exit: still,
  states: ["normal"] }] };

const storedDoc = async (channel: Channel): Promise<unknown> =>
  JSON.parse((await sql(channel, "SELECT doc FROM alert WHERE name = 'Farbe'"))[0]!.doc as string);
const admin = (channel: Channel, path: string, body?: unknown): Promise<Response> =>
  handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), testEnv);

describe("Zweite Textfarbe im Dokument", () => {
  it("übersteht Speichern, Export, Import und Zurückholen", async () => {
    const channel = await addChannel();
    const created = await newAlert(channel, "Farbe");
    const alert = await call(channel, "PUT", `/alerts/${String(created.id)}`, { name: "Farbe", doc: value, ...identity(created) });
    expect(alert.doc).toEqual(value);
    expect(await storedDoc(channel)).toEqual(value);

    const file = await (await admin(channel, "/export")).json() as Json;
    expect((file.alerts as Json[]).find((item) => item.name === "Farbe")!.doc).toEqual(value);
    const other = await addChannel();
    const imported = await admin(other, "/import", file);
    expect(imported.status, await imported.text()).toBe(200);
    expect(await storedDoc(other)).toEqual(value);

    const seq = await remove(channel, "/alerts", alert);
    const { plan_id } = await check(channel, [seq]);
    expect(await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id })).toMatchObject({ restored: 1 });
    expect(await storedDoc(channel)).toEqual(value);
  });
});
