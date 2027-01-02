import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { confirmLive, type SaveResult } from "../../src/dashboard/shell/live-ask";
import { keys } from "../../src/dashboard/data/keys";
import { createSceneRule } from "../../src/dashboard/scenes/scene-new-alert";
import { createdAlertLockedText, sceneAlertLeaveText } from "../../src/dashboard/scenes/scene-texts";
import { alertWith, editor, openScene, save, server, startServer } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const RULE_RECORD_ID = "abcde001-cdef-4abc-8def-abcdefabcdef";

async function saveDraft(): Promise<SaveResult> {
  let outcome!: SaveResult;
  await act(async () => { outcome = await getDraftSnapshot().get("scene")!.save(); });
  return outcome;
}

async function createPendingAlert(eventType: "channel.raid" | "channel.follow" = "channel.raid", name = "Neuer Alert",
  ruleRecordId = RULE_RECORD_ID) {
  const result = await act(async () => editor.createAlert!.create({ name, preset: "banner", eventType, ruleRecordId }));
  if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
  expect(editor.edits!.putNewAlert(result.alert, result.rule)).toBe(true);
  await waitFor(() => expect(editor.edits!.isDirty).toBe(true));
  return result;
}

describe("neuer Alert aus einer Szene", () => {
  it("führt mit tellAlertInLibrary aus der Meldung zum gewählten Alert", async () => {
    await openScene("irl");
    act(() => editor.edits!.tellAlertInLibrary(47, createdAlertLockedText("Geburtstag")));
    const message = document.querySelector<HTMLElement>("[data-toast]")!;
    expect(message).toHaveTextContent("„Geburtstag“ ist angelegt, kam aber nicht in die Szene: Der Editor ist gerade gesperrt. Er steht unter „Alerts“.");
    fireEvent.click(within(message).getByRole("button", { name: "Zu „Alerts“" }));
    expect(server.alertsOpened).toBe(1);
    expect(server.alertIdsOpened).toEqual([47]);
  });

  it("verspricht bei einem vorhandenen Alert mit Regel nichts über die Bibliothek", async () => {
    server.sceneRules = [{ record_id: "existing-rule", event_type: "channel.raid", position: 0,
      always_actions: [{ type: "alert", alert_id: 41 }] }];
    await openScene("main");
    act(() => editor.edits!.putAlert(server.alerts[0]!, true));

    expect(getDraftSnapshot().get("scene")?.leaveNote).toBeUndefined();
  });

  it("nennt einen neuen Alert ohne Auslöser im Verlassen-Dialog", async () => {
    await openScene("irl");
    const result = await act(async () => editor.createAlert!.create({ name: "Ohne Auslöser", preset: "card" }));
    if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
    act(() => { editor.edits!.putNewAlert(result.alert); });

    expect(getDraftSnapshot().get("scene")?.leaveNote)
      .toBe("Speichern legt „Ohne Auslöser“ in die Szene. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.");
  });

  it("nennt eine neue Platzierung in der Szene, ohne sie als dort gespeichert zu bezeichnen", () => {
    expect(sceneAlertLeaveText([{ name: "Geburtstag", hasRule: true }]))
      .toBe("Speichern legt „Geburtstag“ in die Szene und legt die Regel an. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.");
    expect(sceneAlertLeaveText([{ name: "Geburtstag", hasRule: false }]))
      .toBe("Speichern legt „Geburtstag“ in die Szene. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.");
  });

  it("legt ihn sofort in der Bibliothek an und speichert Platz und Regel zusammen", async () => {
    await openScene("irl");
    const ruleReads = server.reads.filter((path) => path === "/rules").length;
    const result = await createPendingAlert();

    expect(vi.mocked(confirmLive)).not.toHaveBeenCalled();
    expect(server.sent).toEqual([{ method: "POST", path: "/alerts", body: expect.objectContaining({ name: "Neuer Alert", expected_revision: 0 }) }]);
    expect(server.sceneRules).toEqual([]);
    expect(server.reads.filter((path) => path === "/rules")).toHaveLength(ruleReads);
    expect(getDraftSnapshot().get("scene")?.leaveNote)
      .toBe("Speichern legt „Neuer Alert“ in die Szene und legt die Regel an. Verwerfen lässt ihn unter „Alerts“, ohne Auslöser.");

    await save();

    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toMatchObject({ method: "PUT", path: "/overlays/irl/content", body: {
      alerts: [{ id: result.alert.id, record_id: result.alert.record_id, placed: true }],
      rules: [{ record_id: RULE_RECORD_ID, event_type: "channel.raid", alert: { id: result.alert.id, record_id: result.alert.record_id } }]
    } });
    expect(server.sceneRules).toHaveLength(1);
    expect(server.sceneRules[0]).toMatchObject({ event_type: "channel.raid", choices: [{ actions: [{ type: "alert", alert_id: result.alert.id }] }] });
    expect(server.sent.some(({ path }) => path === "/rules")).toBe(false);
  });

  it("bestätigt nach verlorener Antwort den ganzen atomaren Auftrag", async () => {
    await openScene("irl");
    await createPendingAlert();
    server.loseAfterWrite = true;

    expect(await saveDraft()).toBe("saved");

    expect(editor.edits!.isDirty).toBe(false);
    expect(editor.edits!.draft.pendingRules).toEqual({});
    expect(server.sceneRules).toHaveLength(1);
    expect(server.alerts.at(-1)!.places).toContainEqual(expect.objectContaining({ overlay: "irl", on: true }));
    expect(server.reads).toContain("/rules");

    act(() => { editor.edits!.switchOn([41], true); });
    expect(getDraftSnapshot().get("scene")?.leaveNote).toBeUndefined();
  });

  it("vergisst einen gespeicherten Alert ohne Regel im Verlassen-Hinweis", async () => {
    await openScene("irl");
    const result = await act(async () => editor.createAlert!.create({ name: "Ohne Auslöser", preset: "card" }));
    if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
    expect(editor.edits!.putNewAlert(result.alert)).toBe(true);
    await waitFor(() => expect(editor.edits!.isDirty).toBe(true));
    await save();

    act(() => { editor.edits!.switchOn([41], true); });

    expect(editor.edits!.isDirty).toBe(true);
    expect(getDraftSnapshot().get("scene")?.leaveNote).toBeUndefined();
  });

  it("vergisst gespeicherte Alerts im Verlassen-Hinweis, auch wenn der Entwurf danach erneut geändert wird", async () => {
    await openScene("irl");
    await createPendingAlert();
    await save();

    act(() => { editor.edits!.switchOn([41], true); });

    expect(editor.edits!.isDirty).toBe(true);
    expect(getDraftSnapshot().get("scene")?.leaveNote).toBeUndefined();
  });

  it("behält nach verlorener Antwort ohne Schreibvorgang die Regelkennung für den nächsten Versuch", async () => {
    await openScene("irl");
    await createPendingAlert();
    server.refuse = (call) => call.path.endsWith("/content")
      ? Response.json({ error: "offline" }, { status: 503 }) : null;

    expect(await saveDraft()).toBe("failed");
    await waitFor(() => expect(editor.edits!.isDirty).toBe(true));
    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toBeDefined();

    server.refuse = null;
    await save();

    const sent = server.sent.filter(({ path }) => path.endsWith("/content"));
    expect(sent).toHaveLength(2);
    expect((sent[0]!.body.rules as Array<{ record_id: string }>)[0]!.record_id).toBe(RULE_RECORD_ID);
    expect((sent[1]!.body.rules as Array<{ record_id: string }>)[0]!.record_id).toBe(RULE_RECORD_ID);
  });

  it("sendet nach dem Abgleich mit Tab 2 nur die Regel weiter und fragt beim Verlassen", async () => {
    const view = await openScene("irl");
    const result = await createPendingAlert();
    server.alerts = server.alerts.map((alert) => alert.record_id === result.alert.record_id
      ? { ...alert, places: [{ overlay: "irl", on: true, place: null }] } : alert);
    act(() => { view.client.setQueryData(keys.alerts("1234"), { alerts: server.alerts }); });
    await waitFor(() => expect(editor.edits!.draft.alerts[result.alert.record_id]).toBeUndefined());

    expect(editor.edits!.isDirty).toBe(true);
    expect(getDraftSnapshot().get("scene")?.liveNote).toContain("Danach spielt „Neuer Alert“ bei „Raid“, wenn keine Regel darüber fängt.");
    expect(getDraftSnapshot().get("scene")?.liveNote).toContain("IRL ist gerade nicht in OBS geöffnet.");
    await save();
    expect(confirmLive).toHaveBeenLastCalledWith("save", expect.stringContaining("Solange das so ist, ist der Alert nicht zu sehen."));
    expect(server.sent.at(-1)!.body).toEqual({ rules: [expect.objectContaining({ record_id: RULE_RECORD_ID })] });
  });

  it("speichert eine ruhende Regel nicht, erhält sie beim anderen Szenenauftrag und aktiviert dieselbe Kennung wieder", async () => {
    await openScene("irl");
    const result = await createPendingAlert();
    act(() => {
      editor.edits!.putAlert(result.alert, false);
      editor.edits!.switchOn([41], true);
    });
    await waitFor(() => expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toMatchObject({ isResting: true }));

    await save();

    expect(server.sent.at(-1)!.body).not.toHaveProperty("rules");
    expect(server.sceneRules).toEqual([]);
    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toMatchObject({ isResting: true });
    act(() => { editor.edits!.putAlert(result.alert, true); });
    await waitFor(() => expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]?.isResting).toBeUndefined());

    await save();

    expect(server.sent.at(-1)!.body).toMatchObject({ rules: [{ record_id: RULE_RECORD_ID }] });
    expect(server.sceneRules).toHaveLength(1);
  });

  it.each(["rule_limit", "validation_failed"] as const)("behält Regel und Alert im Entwurf und führt bei %s zu Regeln", async (code) => {
    await openScene("irl");
    await createPendingAlert();
    server.refuse = (call) => call.path.endsWith("/content") ? code === "rule_limit"
      ? Response.json({ error: code, kind: "rule", record_id: RULE_RECORD_ID }, { status: 409 })
      : Response.json({ error: code, fields: [{ field: "rules[0].record_id", code: "uuid" }] }, { status: 400 }) : null;

    expect(await saveDraft()).toBe("failed");

    expect(editor.edits!.isDirty).toBe(true);
    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Zu „Regeln“" }));
    expect(server.rulesOpened).toBe(1);
    expect(server.sceneRules).toEqual([]);
  });

  it("behält die ausstehende Regel, wenn ein anderes Element im gemeinsamen Auftrag kollidiert", async () => {
    await openScene("irl");
    const result = await createPendingAlert();
    act(() => { editor.edits!.switchOn([41], true); });
    server.refuse = (call) => {
      if (!call.path.endsWith("/content")) return null;
      server.alerts = server.alerts.map((alert) => alert.id === 41 ? { ...alert,
        places: (alert.places ?? []).map((place) => place.overlay === "irl" ? { ...place, on: true } : place) } : alert);
      return Response.json({ error: "revision_conflict", kind: "alert", id: 41 }, { status: 409 });
    };

    expect(await saveDraft()).toBe("failed");

    expect(server.sent.at(-1)!.body).toMatchObject({ alerts: expect.arrayContaining([
      expect.objectContaining({ id: 41, on: true }), expect.objectContaining({ id: result.alert.id, placed: true })
    ]), rules: [expect.objectContaining({ record_id: RULE_RECORD_ID })] });
    expect(server.alerts.at(-1)!.places).toEqual([]);
    expect(server.sceneRules).toEqual([]);
    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toBeDefined();
    expect(editor.edits!.isDirty).toBe(true);
  });

  it.each(["rule_alert_off", "record_identity_conflict"] as const)("gleicht %s ab und nennt den betroffenen Alert", async (code) => {
    await openScene("irl");
    const result = code === "rule_alert_off"
      ? await act(async () => editor.createAlert!.create({ name: "Neuer Alert", preset: "banner" }))
      : await createPendingAlert();
    if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
    if (code === "rule_alert_off") {
      act(() => { expect(editor.edits!.putNewAlert(result.alert)).toBe(true); });
      await waitFor(() => expect(editor.edits!.isDirty).toBe(true));
      await save();
      expect(editor.edits!.putNewAlert(result.alert, createSceneRule(result.alert, "channel.raid", RULE_RECORD_ID))).toBe(true);
      server.refuse = (call) => {
        if (!call.path.endsWith("/content")) return null;
        server.alerts = server.alerts.map((alert) => alert.record_id === result.alert.record_id
          ? { ...alert, places: [{ overlay: "irl", on: false, place: null }] } : alert);
        return Response.json({ error: "rule_alert_off", kind: "rule", record_id: RULE_RECORD_ID }, { status: 409 });
      };
      await saveDraft();
      expect(editor.edits!.isDirty).toBe(false);
      expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toMatchObject({ isResting: true });
      expect(screen.getByText(/„Neuer Alert“ ist in der Szene inzwischen ausgeschaltet/u)).toBeInTheDocument();
      return;
    }
    server.refuse = (call) => {
      if (!call.path.endsWith("/content")) return null;
      server.sceneRules = [{ record_id: RULE_RECORD_ID, event_type: "channel.follow",
        choices: [{ actions: [{ type: "alert", alert_id: result.alert.id }] }] }];
      return Response.json({ error: code, kind: "rule", record_id: RULE_RECORD_ID }, { status: 409 });
    };

    await saveDraft();

    expect(editor.edits!.isDirty).toBe(true);
    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toBeDefined();
    expect(screen.getByText(/„Neuer Alert“ oder seine Regel wurde inzwischen geändert/u)).toBeInTheDocument();
  });

  it("behält den gesendeten Auftrag, wenn nach verlorener Antwort das erste Neuladen scheitert", async () => {
    await openScene("irl");
    const result = await createPendingAlert();
    server.loseAfterWrite = true;
    let fail = true;
    server.misread = (path) => {
      if (path === "/alerts" && fail) {
        fail = false;
        return Response.json({ error: "offline" }, { status: 503 });
      }
      return null;
    };

    await saveDraft();

    await waitFor(() => expect(editor.edits!.remedy?.label).toBe("Neu laden"));
    server.alerts = server.alerts.map((alert) => alert.record_id === result.alert.record_id ? { ...alert, places: [] } : alert);
    await act(async () => { editor.edits!.remedy!.run(); });

    expect(editor.edits!.isDirty).toBe(false);
    expect(editor.edits!.draft).toMatchObject({ alerts: {}, pendingRules: {} });
    expect(editor.edits!.saved.alerts!.find(({ record_id }) => record_id === result.alert.record_id)!.places).toEqual([]);
    expect(server.sceneRules).toHaveLength(1);
  });

  it("behält den Regelkonflikt für die Meldung, wenn das erste Neuladen scheitert", async () => {
    await openScene("irl");
    await createPendingAlert();
    server.refuse = (call) => call.path.endsWith("/content")
      ? Response.json({ error: "record_identity_conflict", kind: "rule", record_id: RULE_RECORD_ID }, { status: 409 }) : null;
    let fail = true;
    server.misread = (path) => {
      if (path === "/alerts" && fail) {
        fail = false;
        return Response.json({ error: "offline" }, { status: 503 });
      }
      return null;
    };

    await saveDraft();
    await waitFor(() => expect(editor.edits!.remedy?.label).toBe("Neu laden"));
    server.refuse = null;
    await act(async () => { editor.edits!.remedy!.run(); });

    expect(screen.getByText(/„Neuer Alert“ oder seine Regel wurde inzwischen geändert/u)).toBeInTheDocument();
  });

  it("verwirft die ausstehende Regel, lässt den Alert aber ohne Auslöser in Alerts", async () => {
    await openScene("irl");
    await createPendingAlert();

    act(() => getDraftSnapshot().get("scene")!.discard());

    expect(editor.edits!.isDirty).toBe(false);
    expect(editor.edits!.draft.pendingRules).toEqual({});
    expect(server.alerts.at(-1)!.places).toEqual([]);
    expect(screen.getByText(/bleibt unter „Alerts“, ohne Auslöser/u)).toBeInTheDocument();
  });

  it("sagt nach dem Verwerfen, wenn Tab zwei den Alert schon in die Szene gelegt hat", async () => {
    const view = await openScene("irl");
    const result = await createPendingAlert();
    server.alerts = server.alerts.map((alert) => alert.record_id === result.alert.record_id
      ? { ...alert, places: [{ overlay: "irl", on: true, place: null }] } : alert);
    act(() => { view.client.setQueryData(keys.alerts("1234"), { alerts: server.alerts }); });
    await waitFor(() => expect(editor.edits!.draft.alerts[result.alert.record_id]).toBeUndefined());

    act(() => getDraftSnapshot().get("scene")!.discard());

    expect(screen.getByText("„Neuer Alert“ hat noch keinen Auslöser.")).toBeInTheDocument();
    expect(server.sceneRules).toEqual([]);
  });

  it("nennt nach einem Speichern auch einen ruhenden Alert beim Verwerfen", async () => {
    await openScene("irl");
    const result = await createPendingAlert();
    act(() => { editor.edits!.switchOn([result.alert.id], false); });
    await waitFor(() => expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toMatchObject({ isResting: true }));
    await save();

    expect(editor.edits!.draft.pendingRules[RULE_RECORD_ID]).toMatchObject({ isResting: true });
    act(() => getDraftSnapshot().get("scene")!.discard());

    expect(screen.getByText("„Neuer Alert“ hat noch keinen Auslöser.")).toBeInTheDocument();
  });

  it("nennt denselben Alertnamen beim Verwerfen nur einmal", async () => {
    await openScene("irl");
    await createPendingAlert("channel.raid", "Doppelt");
    await createPendingAlert("channel.follow", "Doppelt", "abcde002-cdef-4abc-8def-abcdefabcdef");

    act(() => getDraftSnapshot().get("scene")!.discard());

    const text = document.querySelector(".toast-region")!.textContent ?? "";
    expect(text).toContain("„Doppelt“ bleibt unter „Alerts“, ohne Auslöser.");
    expect(text.match(/„Doppelt“/gu)).toHaveLength(1);
  });

  it("übernimmt nach einem unklaren Ausgang keinen gleichnamigen Alert aus Tab zwei", async () => {
    await openScene("irl");
    server.refuse = (call) => {
      if (call.path !== "/alerts" || call.method !== "POST") return null;
      server.alerts = [...server.alerts, alertWith(undefined, [], { id: 42, record_id: "from-other-tab", name: String(call.body.name), places: [] })];
      return Response.json({ error: "request_failed" }, { status: 503 });
    };

    const result = await act(async () => editor.createAlert!.create({ name: "Doppelt", preset: "card", eventType: "channel.raid",
      ruleRecordId: "abcde002-cdef-4abc-8def-abcdefabcdef" }));

    expect(result).toMatchObject({ isLeft: false, problem: { isUnclear: true } });
    expect(editor.edits!.draft.alerts).toEqual({});
    expect(editor.edits!.draft.pendingRules).toEqual({});
    expect(editor.edits!.isDirty).toBe(false);
    expect(server.alerts.at(-1)).toMatchObject({ name: "Doppelt", record_id: "from-other-tab", places: [] });
    expect(server.reads.filter((path) => path === "/alerts")).toHaveLength(2);
  });

  it("nimmt eine Antwort nach dem Szenenwechsel nicht mehr in den alten Entwurf auf", async () => {
    const view = await openScene("irl");
    let release!: () => void;
    server.gate = new Promise<void>((resolve) => { release = resolve; });
    let resultPromise!: ReturnType<NonNullable<typeof editor.createAlert>["create"]>;
    act(() => { resultPromise = editor.createAlert!.create({ name: "Unterwegs", preset: "card", eventType: "channel.follow",
      ruleRecordId: "abcde003-cdef-4abc-8def-abcdefabcdef" }); });
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(await act(async () => editor.createAlert!.create({ name: "Doppelt", preset: "banner" }))).toBeNull();
    expect(server.sent).toHaveLength(1);

    act(() => view.show("main"));
    await act(async () => { release(); });
    const result = await resultPromise;

    expect(result).toMatchObject({ isLeft: true, alert: { name: "Unterwegs" } });
    expect(editor.edits!.draft.pendingRules).toEqual({});
    expect(server.alerts.at(-1)!.places).toEqual([]);
  });

  it("lässt einen Alert in der Bibliothek, wenn die Szene beim Eintreffen gesperrt ist", async () => {
    await openScene("irl");
    let release!: () => void;
    server.gate = new Promise<void>((resolve) => { release = resolve; });
    act(() => { editor.edits!.switchOn([41], true); });
    let saving!: Promise<SaveResult>;
    await act(async () => { saving = getDraftSnapshot().get("scene")!.save(); await Promise.resolve(); });
    await waitFor(() => expect(editor.edits!.isBusy).toBe(true));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    server.gate = null;

    const result = await act(async () => editor.createAlert!.create({ name: "Gesperrt", preset: "banner", eventType: "channel.raid",
      ruleRecordId: "abcde004-cdef-4abc-8def-abcdefabcdef" }));
    if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
    expect(editor.edits!.putNewAlert(result.alert, result.rule)).toBe(false);
    expect(server.alerts.at(-1)!.places).toEqual([]);

    await act(async () => { release(); await saving; });
    expect(server.sceneRules).toEqual([]);
    expect(server.alerts.at(-1)!.places).toEqual([]);
  });
});
