import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { playedMedia, summaryWithMedia } from "../../src/channel/media-choice";
import { markPersonalMediaPlayed, readPersonalMediaState } from "../../src/channel/personal-media";
import type { EventSqlRow } from "../../src/channel/types";
import {
  cleanupPersonalMedia, imageLayer, mediaDocument, mediaUrl, person, personalAlert, setupPersonalMedia, videoLayer,
  type Overlay
} from "./personal-media-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { holdFetchRequest } from "./test-lifecycle";

afterEach(cleanupPersonalMedia);

const BOTH = [["mit Medienliste", true], ["ohne Medienliste", false]] as const;

describe("Wahl des persönlichen Videos", () => {
  it.each(BOTH)("spielt für dieselbe Person nie zweimal dasselbe Video hintereinander (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test, { list });
    await test.instance.setMediaRandomForTest([0, 0, 0, 0, 0, 0]);
    const played: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      const alert = await test.play(`sub-${String(index)}`);
      const id = (await test.chosen(`sub-${String(index)}`))!;
      expect(mediaUrl(alert)).toContain(id === videos[0] ? "media%2Fa?" : "media%2Fb?");
      played.push(id);
    }
    expect(played).toEqual([0, 1, 0, 1, 0, 1].map((index) => videos[index]));
    expect((await test.plan("sub-5")).personal_media).toEqual({ user_id: "1001", media_ids: videos,
      choice: { alert_id: alertId, layer_id: "clip", media_id: videos[1] } });
    expect((await test.render("sub-5")).media_choice).toEqual({ media_id: videos[1], name: "b", kind: "video", personal: true });
    expect(await test.render("sub-5")).not.toHaveProperty("personal_media_issue");
    expect(await test.lastPlayed()).toEqual([["1001", videos[1]]]);
  });

  it("wechselt auch, wenn der zweite Sub mit Priorität überholt", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { durations: [5_000, 5_000, 5_000] });
    await test.instance.setMediaRandomForTest([0, 0, 0]);
    await test.play("before");
    await test.enqueue("overtaken");
    await test.enqueue("overtaking");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'overtaking'");
    await test.finish("overtaking", await test.deliver());
    await test.finish("overtaken", await test.deliver());
    expect([await test.chosen("before"), await test.chosen("overtaking"), await test.chosen("overtaken")])
      .toEqual([videos[0], videos[1], videos[0]]);
  });

  it("spielt ein einziges Video jedes Mal", async () => {
    const test = await setupPersonalMedia();
    await personalAlert(test, { durations: [5_000] });
    for (const id of ["one", "two", "three"]) expect(mediaUrl(await test.play(id))).toContain("media%2Fa?");
  });

  it("wählt nur unter vorhandenen Videos der Person", async () => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test, { durations: [5_000, 5_000, 5_000] });
    const picture = await test.image("picture");
    await test.sql("DELETE FROM media WHERE id = ?", videos[0]!);
    await test.trash(videos[1]!);
    await test.enqueue("left");
    await test.patchPlan("left", "$.personal_media.media_ids", [picture, "x", null, ...videos]);
    const plan = await test.plan("left");
    const stand = await runInDurableObject(test.stub, (_instance, state) => readPersonalMediaState(state.storage.sql, plan, alertId));
    expect(stand).toEqual({ issue: null, user_id: "1001", target: { layer_id: "clip", via: "layer" },
      videos: [{ id: videos[2], name: "c" }] });
    expect(mediaUrl(await test.deliver())).toContain("media%2Fc?");
  });

  it("spielt ohne vorhandenes Video die Medienliste des Alerts wie zuvor und nennt den Grund", async () => {
    const test = await setupPersonalMedia();
    const { alertId, own, videos } = await personalAlert(test, { list: true });
    for (const id of videos) await test.trash(id);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    const alert = await test.play("gone");
    expect(mediaUrl(alert)).toContain("media%2Fown-b?");
    expect(await test.plan("gone")).toMatchObject({ media_choice: { alert_id: alertId, media_id: own[1] },
      personal_media: { user_id: "1001", media_ids: videos } });
    expect(await test.chosen("gone")).toBeUndefined();
    expect(await test.render("gone")).toMatchObject({ personal_media_issue: "no_video",
      media_choice: { media_id: own[1], name: "own-b", kind: "video" } });
    expect((await test.render("gone")).media_choice).not.toHaveProperty("personal");
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: own[1], media_next_id: null });
    expect(await test.lastPlayed()).toBeNull();
  });

  it("nennt no_video auch ohne Medienliste und bei einer Zeile ohne Videos", async () => {
    const test = await setupPersonalMedia();
    const { alertId } = await personalAlert(test);
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1003", [])]);
    expect(mediaUrl(await test.play("empty", "1003"))).toContain("media%2Fown-a?");
    const render = await test.render("empty");
    expect(render).toMatchObject({ personal_media_issue: "no_video" });
    expect(render).not.toHaveProperty("media_choice");
  });

  it("spielt einen Alert ohne Video-Ebene unverändert und nennt no_layer vor no_video", async () => {
    const test = await setupPersonalMedia();
    const pictures = [await test.image("one"), await test.image("two")];
    const clip = await test.video("a");
    const plain = await test.createAlert(mediaDocument([imageLayer(pictures[0]!)]));
    // Eine Liste an einer Bild-Ebene ist kein Ziel, auch nicht neben einer Video-Ebene.
    const listed = await test.createAlert(mediaDocument([imageLayer(pictures[0]!, { media_list: { ids: pictures } }), videoLayer(clip)]));
    await test.addRule([{ type: "alert", alert_id: plain }], [person("1001", [clip]), person("1003", [])]);
    await test.addRule([{ type: "alert", alert_id: listed }], [person("1002", [clip])]);
    for (const userId of ["1001", "1003"]) {
      expect(mediaUrl(await test.play(`plain-${userId}`, userId), "image")).toContain("media%2Fone?");
      expect((await test.render(`plain-${userId}`)).personal_media_issue).toBe("no_layer");
    }
    await test.play("listed", "1002");
    expect(await test.render("listed")).toMatchObject({ personal_media_issue: "no_layer", media_choice: { kind: "image" } });
    expect((await test.instance.alertMediaStateForTest(listed)).media_last_id).toEqual(expect.any(Number));
    expect(await test.lastPlayed()).toBeNull();
  });
});

describe("Vorschlag des Vorladens", () => {
  it("gilt, wenn er nicht das zuletzt gespielte Video der Person ist", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { durations: [5_000, 5_000, 5_000] });
    await test.instance.setMediaRandomForTest([0, 0, 0]);
    await test.enqueue("suggested");
    await test.patchPlan("suggested", "$.personal_media.preload", videos[2]);
    await test.finish("suggested", await test.deliver());
    expect(await test.chosen("suggested")).toBe(videos[2]);
    expect((await test.plan("suggested")).personal_media).toMatchObject({ preload: videos[2] });

    await test.enqueue("outdated");
    await test.patchPlan("outdated", "$.personal_media.preload", videos[2]);
    await test.finish("outdated", await test.deliver());
    expect(await test.chosen("outdated")).toBe(videos[0]);

    await test.trash(videos[2]!);
    await test.enqueue("deleted");
    await test.patchPlan("deleted", "$.personal_media.preload", videos[2]);
    await test.finish("deleted", await test.deliver());
    expect(await test.chosen("deleted")).toBe(videos[1]);
  });
});

describe("Zustellwiederholung", () => {
  it.each(BOTH)("behält das Video des Ereignisses (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { list, durations: [5_000, 5_000, 5_000] });
    await test.instance.setMediaRandomForTest([0.5]);
    await test.enqueue("broken");
    const first = await test.deliver();
    const second = await test.reconnect("broken");
    await test.instance.setMediaRandomForTest([0, 0]);
    const again = await test.deliver(second);
    expect(again.delivery_id).not.toBe(first.delivery_id);
    expect(mediaUrl(again)).toBe(mediaUrl(first));
    expect(await test.chosen("broken")).toBe(videos[1]);
    expect(await test.lastPlayed()).toEqual([["1001", videos[1]]]);
  });

  it("wählt neu, wenn das Video inzwischen gelöscht ist", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test);
    await test.instance.setMediaRandomForTest([0]);
    await test.enqueue("deleted");
    await test.deliver();
    const second = await test.reconnect("deleted");
    await test.trash(videos[0]!);
    expect(mediaUrl(await test.deliver(second))).toContain("media%2Fb?");
    expect(await test.chosen("deleted")).toBe(videos[1]);
  });

  it.each([["bekommt", false], ["verliert", true]] as const)(
    "behält das Video, wenn der Alert eine Medienliste %s", async (_name, list) => {
      const test = await setupPersonalMedia();
      const { alertId, own, videos } = await personalAlert(test, { list });
      await test.instance.setMediaRandomForTest([0.99, 0, 0]);
      await test.enqueue("changed");
      await test.deliver();
      const second = await test.reconnect("changed");
      await test.instance.setAlertDocRawForTest(alertId, JSON.stringify(mediaDocument([
        videoLayer(own[0]!, { id: "other", ...(list ? {} : { media_list: { ids: own } }) })])));
      const again = await test.deliver(second);
      expect(mediaUrl(again, "other")).toContain("media%2Fb?");
      expect((await test.plan("changed")).personal_media).toMatchObject({
        choice: { alert_id: alertId, layer_id: "other", media_id: videos[1] } });
      expect((await test.render("changed")).media_choice).toMatchObject({ media_id: videos[1], personal: true });
    });

  it("räumt Wahl und Grund des früheren Versuchs auf", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { durations: [5_000] });
    await test.enqueue("turns");
    await test.deliver();
    const second = await test.reconnect("turns");
    await test.trash(videos[0]!);
    expect(mediaUrl(await test.deliver(second))).toContain("media%2Fown-a?");
    expect(await test.chosen("turns")).toBeUndefined();
    expect(await test.render("turns")).toMatchObject({ personal_media_issue: "no_video" });
    expect(await test.render("turns")).not.toHaveProperty("media_choice");

    // Mehr als eine Trennung lässt das Ereignis scheitern, deshalb kommt es hier von Hand zurück in die Warteschlange.
    await test.sql("UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, owner_gen = NULL WHERE message_id = 'turns'");
    await test.trash(videos[0]!, false);
    expect(mediaUrl(await test.deliver(second))).toContain("media%2Fa?");
    expect(await test.render("turns")).toMatchObject({ media_choice: { personal: true } });
    expect(await test.render("turns")).not.toHaveProperty("personal_media_issue");
  });
});

describe("Wahl, die vor dem Senden zurückgestellt wurde", () => {
  /** Regel für eine Person, deren Avatar Twitch erst nennt: So lässt sich die Vorbereitung anhalten. */
  async function heldPerson(list: boolean) {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test, { list, durations: [5_000, 5_000, 5_000] });
    const userId = uniqueTwitchId();
    await test.addRule([{ type: "alert", alert_id: alertId }], [person(userId, videos)]);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    /** Stellt den Kopf der Warteschlange zu und wechselt das Overlay, bevor die Nachricht gesendet ist. */
    const abortInPrep = async (id: string): Promise<Overlay> => {
      const held = await holdFetchRequest(test.instance, "/helix/users");
      const processing = test.instance.processQueuedAlertForTest();
      await held.reached();
      const next = await test.openSecond();
      await held.release();
      await processing;
      expect(await test.row(id)).toMatchObject({ status: "queued" });
      expect((await test.render(id)).reason).toBe("owner_changed");
      return next;
    };
    return { test, videos, userId, abortInPrep };
  }

  it.each(BOTH)("weicht aus, wenn ein überholendes Ereignis derselben Person ihr Video spielt (%s)", async (_name, list) => {
    const { test, videos, userId, abortInPrep } = await heldPerson(list);
    await test.instance.setMediaRandomForTest([0, 0, 0]);
    await test.enqueue("overtaken", userId);
    const second = await abortInPrep("overtaken");
    expect(await test.chosen("overtaken")).toBe(videos[0]);
    expect(await test.row("overtaken")).toMatchObject({ delivery_attempts: 0 });

    await test.enqueue("overtaking", userId);
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'overtaking'");
    const overtaking = await test.deliver(second);
    expect(mediaUrl(overtaking)).toContain("media%2Fa?");
    await test.finish("overtaking", overtaking, second);

    const overtaken = await test.deliver(second);
    expect(overtaken.id).toBe(String((await test.row("overtaken")).seq));
    expect(mediaUrl(overtaken)).toContain("media%2Fb?");
    expect(await test.chosen("overtaken")).toBe(videos[1]);
    expect(await test.lastPlayed()).toEqual([[userId, videos[1]]]);
  });

  it.each(BOTH)("gilt weiter, wenn niemand überholt (%s)", async (_name, list) => {
    const { test, videos, userId, abortInPrep } = await heldPerson(list);
    await test.instance.setMediaRandomForTest([0.99, 0]);
    await test.enqueue("alone", userId);
    const second = await abortInPrep("alone");
    expect(mediaUrl(await test.deliver(second))).toContain("media%2Fc?");
    expect(await test.chosen("alone")).toBe(videos[2]);
  });

  it("bleibt nach dem Senden gebunden, auch wenn die Wiederholung in der Vorbereitung abbricht", async () => {
    const { test, videos, userId, abortInPrep } = await heldPerson(false);
    await test.instance.setMediaRandomForTest([0, 0.99, 0.99]);
    await test.enqueue("sent", userId);
    const first = await test.deliver();
    await test.reconnect("sent");
    expect(await test.lastPlayed()).toEqual([[userId, videos[0]]]);
    const third = await abortInPrep("sent");
    expect(await test.row("sent")).toMatchObject({ delivery_attempts: 1 });
    const again = await test.deliver(third);
    expect(again.delivery_id).not.toBe(first.delivery_id);
    expect(mediaUrl(again)).toBe(mediaUrl(first));
  });
});

describe("was die Wahl nicht berührt", () => {
  it("lässt Abwechslung und Reservierung der Medienliste stehen und entfernt deren Wahl aus dem Plan", async () => {
    const test = await setupPersonalMedia();
    const { alertId, own } = await personalAlert(test, { list: true });
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, own[1]!);
    const before = await test.instance.alertMediaStateForTest(alertId);
    await test.enqueue("personal");
    await test.patchPlan("personal", "$.media_choice", { alert_id: alertId, layer_id: "clip", media_id: own[1] });
    await test.finish("personal", await test.deliver());
    expect(await test.chosen("personal")).toEqual(expect.any(Number));
    expect(await test.plan("personal")).not.toHaveProperty("media_choice");
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(before);
  });

  it("behält, was zwischen dem Lesen der Zeile und der Wahl in plan und render landet", async () => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test);
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1003", videos)],
      { always_actions: [{ type: "counter", counter: "personal_stale", delta: 1 }] });
    await test.enqueue("stale", "1003");
    const stale = await test.row("stale") as unknown as EventSqlRow;
    await test.instance.runFxForTest();
    await test.patchPlan("stale", "$.text_override", "Frischer Text");
    await runInDurableObject(test.stub, async (instance, state) => {
      const channel = instance as unknown as { getOwner(role: "overlay"): WebSocket; fetcher: typeof fetch;
        buildAndSendReservedAlert(row: EventSqlRow, owner: WebSocket, ownerGen: number, deadlineAt: number,
          fetcher: typeof fetch): Promise<void> };
      const owner = channel.getOwner("overlay");
      const { ownerGen } = owner.deserializeAttachment() as { ownerGen: number };
      state.storage.sql.exec("UPDATE event SET status = 'playing', phase = 'prep', deadline_at = ?, owner_gen = ? WHERE seq = ?",
        Date.now() + 10_000, ownerGen, stale.seq);
      await channel.buildAndSendReservedAlert(stale, owner, ownerGen, Date.now() + 8_000, channel.fetcher);
    });
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    expect(test.overlay.alerts()[0]!.scene.layers.some((layer) => layer.text === "Frischer Text")).toBe(true);
    const plan = await test.plan("stale");
    expect(plan).toMatchObject({ text_override: "Frischer Text", personal_media: { choice: { alert_id: alertId } } });
    expect((plan.actions as Array<Record<string, unknown>>).find((action) => action.type === "counter")).toMatchObject({ state: "done" });
    expect(await test.render("stale")).toMatchObject({ media_choice: { personal: true },
      fx: [expect.objectContaining({ type: "counter", state: "done" })] });
  });

  it("behält Wahl und Aktionsergebnis, wenn die Aktion während des Szenenbaus endet", async () => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test);
    const userId = uniqueTwitchId();
    await test.addRule([{ type: "alert", alert_id: alertId }], [person(userId, videos)],
      { always_actions: [{ type: "counter", counter: "personal_parallel", delta: 1 }] });
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    await test.enqueue("parallel", userId);
    const held = await holdFetchRequest(test.instance, "/helix/users");
    const processing = test.instance.processQueuedAlertForTest();
    await held.reached();
    // Gewählt ist schon, gespielt noch nicht.
    expect(await test.chosen("parallel")).toEqual(expect.any(Number));
    expect(await test.lastPlayed()).toBeNull();
    await test.instance.runFxForTest();
    await held.release();
    await processing;
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    expect(await test.render("parallel")).toMatchObject({ media_choice: { personal: true },
      fx: [expect.objectContaining({ type: "counter", state: "done" })] });
    expect(await test.lastPlayed()).toEqual([[userId, await test.chosen("parallel")]]);
  });

  it("spielt im Replay die gespeicherte Szene, ohne „zuletzt gespielt“ zu ändern", async () => {
    const test = await setupPersonalMedia();
    const { alertId, own, videos } = await personalAlert(test, { list: true });
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, own[1]!);
    await test.instance.setMediaRandomForTest([0, 0]);
    const first = await test.play("first");
    await test.play("second");
    const before = { last: await test.lastPlayed(), media: await test.instance.alertMediaStateForTest(alertId) };
    expect(before.last).toEqual([["1001", videos[1]]]);
    const replayed = await test.replay("first");
    expect(mediaUrl(replayed.alert)).toBe(mediaUrl(first));
    expect((await test.render(replayed.id)).media_choice).toEqual({ media_id: videos[0], name: "a", kind: "video", personal: true });
    expect({ last: await test.lastPlayed(), media: await test.instance.alertMediaStateForTest(alertId) }).toEqual(before);
  });

  it("schreibt für eine Regel ohne Tabelle nichts Neues", async () => {
    const test = await setupPersonalMedia();
    const { alertId } = await personalAlert(test, { list: true });
    await test.addRule([{ type: "alert", alert_id: alertId }], null, {}, [{ field: "twitch.user_id", op: "eq", value: "1003" }]);
    await test.play("plain", "1003");
    expect(await test.plan("plain")).not.toHaveProperty("personal_media");
    expect(await test.render("plain")).not.toHaveProperty("personal_media_issue");
    expect((await test.render("plain")).media_choice).not.toHaveProperty("personal");
    expect(await test.lastPlayed()).toBeNull();
  });
});

describe("„zuletzt gespielt“", () => {
  it("gilt je Person über zwei Regeln", async () => {
    const test = await setupPersonalMedia();
    const { ruleId, videos, alertId } = await personalAlert(test);
    const second = await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", videos)]);
    await test.instance.setMediaRandomForTest([0, 0, 0]);
    await test.play("one");
    await test.play("other", "1002");
    await test.sql("UPDATE rule SET enabled = 0 WHERE id = ?", (await test.row("one")).rule_id as number);
    await test.play("two");
    expect(new Set([(await test.row("one")).rule_id, (await test.row("two")).rule_id])).toEqual(new Set([ruleId, second]));
    expect([await test.chosen("one"), await test.chosen("other"), await test.chosen("two")])
      .toEqual([videos[0], videos[0], videos[1]]);
    expect(await test.lastPlayed()).toEqual([["1002", videos[0]], ["1001", videos[1]]]);
  });

  it("behält 500 Personen und lässt die älteste fallen, gleich welche Zahl ihre ID ist", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { durations: [5_000] });
    // Absteigende IDs: Schlüssel eines Objekts lägen in der umgekehrten Reihenfolge.
    const pairs = Array.from({ length: 500 }, (_, index) => [String(9_000 - index), videos[0]]);
    await test.setLastPlayed(JSON.stringify(pairs));
    await test.play("newest");
    expect(await test.lastPlayed()).toEqual([...pairs.slice(1), ["1001", videos[0]]]);
    await runInDurableObject(test.stub, (_instance, state) => markPersonalMediaPlayed(state.storage.sql,
      { personal_media: { user_id: "9001", media_ids: [] } }, { media_choice: { media_id: 7, name: "x", kind: "video", personal: true } }));
    expect(await test.lastPlayed()).toEqual([...pairs.slice(2), ["1001", videos[0]], ["9001", 7]]);
  });

  it.each(["{", "null", "{\"1001\":1}", "[1,null,[\"1001\"],[\"1001\",\"x\"],[1001,2]]"])(
    "liest unlesbaren Inhalt als leer: %s", async (value) => {
      const test = await setupPersonalMedia();
      const { videos } = await personalAlert(test, { durations: [5_000] });
      await test.setLastPlayed(value);
      await test.play("after");
      expect(await test.lastPlayed()).toEqual([["1001", videos[0]]]);
    });

  it("zählt eine gescheiterte Szene nicht", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test);
    await test.instance.setMediaRandomForTest([0, 0]);
    await test.enqueue("failed");
    await test.instance.setEventPayloadForTest("failed", {});
    await test.instance.processQueuedAlertForTest();
    expect(await test.row("failed")).toMatchObject({ status: "failed" });
    expect(await test.render("failed")).toMatchObject({ reason: "scene_build_failed" });
    expect(await test.chosen("failed")).toBe(videos[0]);
    expect(await test.lastPlayed()).toBeNull();
    await test.play("next");
    expect(await test.chosen("next")).toBe(videos[0]);
  });

  it("zählt eine Zustellung nicht, deren Overlay vor dem Senden wechselt", async () => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test);
    const userId = uniqueTwitchId();
    await test.addRule([{ type: "alert", alert_id: alertId }], [person(userId, videos)]);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    await test.enqueue("moved", userId);
    const held = await holdFetchRequest(test.instance, "/helix/users");
    const processing = test.instance.processQueuedAlertForTest();
    await held.reached();
    await test.openSecond();
    await held.release();
    await processing;
    expect(await test.row("moved")).toMatchObject({ status: "queued" });
    expect(await test.chosen("moved")).toEqual(expect.any(Number));
    expect(await test.lastPlayed()).toBeNull();
  });

  it("zählt ein Video nicht, dessen Ebene die Szene ausblendet", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { layer: { states: ["normal"] } });
    await test.instance.setMediaRandomForTest([0, 0, 0]);
    expect(mediaUrl(await test.play("seen"))).toContain("media%2Fa?");
    await test.instance.setBlocklistedUserForTest("1001", true);
    const hidden = await test.play("hidden");
    expect(hidden.scene.state).toBe("neutral");
    expect(mediaUrl(hidden)).toBeUndefined();
    expect(await test.chosen("hidden")).toBe(videos[1]);
    expect(await test.render("hidden")).not.toHaveProperty("media_choice");
    expect(await test.lastPlayed()).toEqual([["1001", videos[0]]]);
    await test.instance.setBlocklistedUserForTest("1001", false);
    expect(mediaUrl(await test.play("third"))).toContain("media%2Fb?");
  });
});

describe("Stand und Event-Log", () => {
  it("liest den Stand aus kaputten Daten, ohne zu werfen", async () => {
    const test = await setupPersonalMedia();
    const { alertId } = await personalAlert(test);
    const read = (plan: unknown, id: number | null = alertId) =>
      runInDurableObject(test.stub, (_instance, state) => readPersonalMediaState(state.storage.sql, plan, id));
    const valid = { personal_media: { user_id: "1001", media_ids: [1] } };
    for (const plan of [null, [], {}, { personal_media: null }, { personal_media: { media_ids: [1] } }]) {
      expect(await read(plan)).toBeNull();
    }
    expect(await read(valid, null)).toBeNull();
    expect(await read(valid, 9_999)).toBeNull();
    expect(await read({ personal_media: { user_id: "1001", media_ids: "x" } })).toEqual({ issue: "no_video" });
    for (const doc of ["{", "null", "{\"layers\":[null]}"]) {
      await test.instance.setAlertDocRawForTest(alertId, doc);
      expect(await read(valid)).toBeNull();
    }
  });

  it("reicht das Merkmal an Detail und Zusammenfassung weiter", () => {
    const choice = { media_id: 3, name: "a-1", kind: "video" };
    expect(playedMedia({ media_choice: { ...choice, personal: true } })).toEqual({ ...choice, personal: true });
    expect(playedMedia({ media_choice: { ...choice, personal: "ja" } })).toEqual(choice);
    expect(playedMedia({ media_choice: choice })).toEqual(choice);
    expect(summaryWithMedia("Sub", { media_choice: { ...choice, personal: true } })).toBe("Sub · a-1");
  });
});
