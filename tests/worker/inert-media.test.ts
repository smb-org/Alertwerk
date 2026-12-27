import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { readElementState } from "../../src/channel/changes/state";
import { validateComposition } from "../../src/shared/compose";
import { handleRequest } from "../../src/index";
import { addChannel, call, check, documentWith, element, identity, lastSeq, manageChannels, newAlert, planned, sql, testEnv,
  video, type Channel, type Json } from "./restore-fixtures";

manageChannels();

const INERT = ["text", "avatar", "speaking", "shape"] as const;

function inertLayer(type: (typeof INERT)[number], mediaId?: number): Json {
  const none = { type: "none", delay_ms: 0, duration_ms: 0 };
  const common = { id: type, name: type, type, x: 0, y: 0, w: 50, h: 20, z: 2, opacity: 1, enter: none, exit: none,
    states: ["normal"], ...(mediaId === undefined ? {} : { media_id: mediaId }) };
  if (type === "text") return { ...common, text: "{name}", role: null, font: "Schibsted Grotesk", weight: 700, size_pct: 8,
    color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null };
  if (type === "avatar") return { ...common, shape: "circle", fit: "cover" };
  if (type === "speaking") return { ...common, style: "bars", color: "#e9a23b" };
  return { ...common, shape: "rect", fill: null, border: null, glow: null };
}

const docWith = (...layers: Json[]): Json => ({ ...documentWith(null), layers });
const staleDoc = (mediaId: number): Json => docWith(...INERT.map((type) => inertLayer(type, mediaId)));
const cleanDoc = (): Json => docWith(...INERT.map((type) => inertLayer(type)));

const rawDoc = async (channel: Channel, id: unknown): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT doc FROM alert WHERE id = ?", id as number))[0]!.doc as string) as Json;

/** An alert as it can be stored from before the check: written past it. */
async function legacyAlert(channel: Channel, name: string, mediaId: number): Promise<Json> {
  const alert = await newAlert(channel, name);
  await channel.rpc.setAlertDocRawForTest!(alert.id, JSON.stringify(staleDoc(mediaId)));
  return alert;
}

describe("media_id on layers without media", () => {
  it.each(INERT)("is rejected on a %s layer", (type) => {
    expect(validateComposition(docWith(inertLayer(type))).errors).toEqual([]);
    expect(validateComposition(docWith(inertLayer(type, 5))).errors)
      .toEqual([{ path: "layers[0].media_id", code: "unexpected" }]);
  });

  it("is no use of a medium, which can be deleted", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    await legacyAlert(channel, "Alt", clip);
    const { media } = await call(channel, "GET", "/media");
    expect((media as Json[]).find((item) => item.id === clip)!.used_by).toEqual([]);
    await call(channel, "DELETE", `/media/${String(clip)}`);
  });

  it("is left out when a stored alert is read, and dropped when it is saved", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    const one = await call(channel, "GET", `/alerts/${String(alert.id)}`);
    expect(one.doc).toEqual(cleanDoc());
    // Reading rewrites nothing, so the prints in the history keep matching.
    expect(await rawDoc(channel, alert.id)).toEqual(staleDoc(clip));
    const all = await call(channel, "GET", "/alerts");
    expect((all.alerts as Json[]).find((item) => item.id === alert.id)!.doc).toEqual(cleanDoc());
    // A page that was opened before still sends the field.
    const saved = await call(channel, "PUT", `/alerts/${String(alert.id)}`,
      { name: "Alt", doc: staleDoc(clip), ...identity(one) });
    expect(saved.doc).toEqual(cleanDoc());
    expect(await rawDoc(channel, alert.id)).toEqual(cleanDoc());
    const created = await call(channel, "POST", "/alerts", { name: "Neu", doc: staleDoc(clip), expected_revision: 0 });
    expect(await rawDoc(channel, created.id)).toEqual(cleanDoc());
  });

  it("is neither exported nor a reason to miss a medium or to drop a layer on import", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    const admin = async (path: string, init: RequestInit = {}): Promise<Json> => {
      const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}${path}`, { ...init,
        headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test",
          "content-type": "application/json" } }), testEnv);
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return JSON.parse(text) as Json;
    };
    const exported = await admin("/export");
    const entry = (exported.alerts as Json[]).find((item) => item.id === alert.id)!;
    expect(entry.doc).toEqual(cleanDoc());
    // An older export still has the field, here with a medium this channel does not know at all.
    entry.doc = staleDoc(999);
    await admin("/import", { method: "POST", body: JSON.stringify(exported) });
    const imported = (await sql(channel, "SELECT doc FROM alert WHERE name = 'Alt'"))[0]!;
    expect(JSON.parse(imported.doc as string)).toEqual(cleanDoc());
  });

  it("does not stand in the way of restoring an older state", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    const current = await call(channel, "GET", `/alerts/${String(alert.id)}`);
    await call(channel, "DELETE", `/alerts/${String(alert.id)}`, identity(current));
    const seq = await lastSeq(channel);
    await call(channel, "DELETE", `/media/${String(clip)}`);
    const plan = await check(channel, [seq]);
    expect(element(plan, alert.record_id as string)).toMatchObject({ status: "full", issues: [] });
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    expect(await rawDoc(channel, alert.id)).toEqual(cleanDoc());
    // Nothing showed the medium, so restoring did not fetch it.
    expect(((await call(channel, "GET", "/media")).media as Json[]).map((item) => item.id)).not.toContain(clip);
  });

  it("reports no conflict for an alert that still has the field", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`,
      { name: "Umbenannt", doc: staleDoc(clip), ...identity(await call(channel, "GET", `/alerts/${String(alert.id)}`)) });
    const seq = await lastSeq(channel);
    const plan = await check(channel, [seq]);
    expect(element(plan, alert.record_id as string)).toMatchObject({ status: "full", issues: [] });
    expect(element(plan, alert.record_id as string).overwrites).toBeUndefined();
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    expect((await sql(channel, "SELECT name FROM alert WHERE id = ?", alert.id as number))[0]!.name).toBe("Alt");
    expect(await rawDoc(channel, alert.id)).toEqual(cleanDoc());
  });

  /** Renames an alert and takes that back: the row is then the old state without the field. */
  async function renameAndRestore(channel: Channel, alert: Json): Promise<number> {
    const current = await call(channel, "GET", `/alerts/${String(alert.id)}`);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Umbenannt", doc: current.doc, ...identity(current) });
    const seq = await lastSeq(channel);
    const plan = await check(channel, [seq]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    return seq;
  }

  it("has nothing to do when the same change is taken back a second time", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    const seq = await renameAndRestore(channel, alert);
    const plan = await check(channel, [seq]);
    expect(element(plan, alert.record_id as string).overwrites).toBeUndefined();
    expect((await planned(channel, { seqs: [seq] })).steps).toEqual([]);
  });

  it("does not take the left out field for newer work on an older change", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Erst", null);
    const one = await call(channel, "GET", `/alerts/${String(alert.id)}`);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Alt", doc: cleanDoc(), ...identity(one) });
    const older = await lastSeq(channel);
    // As a change from before the check left it: the row and the print of the entry with the field.
    await channel.rpc.setAlertDocRawForTest!(alert.id, JSON.stringify(staleDoc(clip)));
    const print = await runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
      readElementState({ sql: state.storage.sql, readKv: () => null }, "alert", alert.record_id as string)!.print);
    await sql(channel, "UPDATE change_element SET after_print = ? WHERE seq = ?", print, older);
    await renameAndRestore(channel, alert);
    const plan = await check(channel, [older]);
    expect(element(plan, alert.record_id as string).overwrites).toBeUndefined();
  });

  it("still warns about newer work", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await legacyAlert(channel, "Alt", clip);
    const seq = await renameAndRestore(channel, alert);
    const current = await call(channel, "GET", `/alerts/${String(alert.id)}`);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Neuer", doc: current.doc, ...identity(current) });
    const plan = await check(channel, [seq]);
    expect(element(plan, alert.record_id as string).overwrites).toBeDefined();
  });
});
