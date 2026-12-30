import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as editorPreview from "../../src/dashboard/editor/preview";
import type { EditorStore } from "../../src/dashboard/editor/store";
import { alertWith, drag, holdQuestion, irl, mainSize, openScene, pointer, row, rowNames, scene, server, startServer, target, type,
  widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>();
  return { ...actual, confirmLive: vi.fn(() => true) };
});

const conflictText = "Diese Platzierung wurde inzwischen geändert – neu geladen.";

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Plätze einer weiteren Szene", () => {
  it("zeichnet einen Alert ohne eigenen Rahmen mit der Leinwand der ersten Szene", async () => {
    server.alerts = [alertWith(undefined, [{ overlay: "irl", on: true, place: { x: 5, y: 40, sw: 90 } }])];
    const resolve = vi.spyOn(editorPreview, "resolveEditorScene");
    await openScene("irl");
    const frame = target("41")!;
    expect(frame).toHaveStyle({ left: "5%", top: "40%", width: "90%" });
    expect(frame.style.aspectRatio).toBe("1920 / 1080");
    const height = Number(frame.querySelector("[data-scene-frame-geometry]")!.textContent!.split(",")[3]);
    expect(height).toBeCloseTo(90 * (1080 / 1920) * (1080 / 1920), 5);
    expect(resolve).toHaveBeenCalled();
    for (const [, , canvas] of resolve.mock.calls) expect(canvas).toEqual(mainSize);
  });

  it("nimmt für einen Alert ohne Eintrag den Platz aus seinem Rahmen", async () => {
    await openScene("irl");
    expect(target("41")).toHaveStyle({ left: "10%", top: "20%", width: "40%" });
  });

  it("schreibt beim Verschieben nur dort und lässt die erste Szene stehen", async () => {
    await openScene("irl");
    const before = server.reads.filter((path) => path === "/overlays").length;
    drag("41", [50, 10]);
    await waitFor(() => expect(server.sent).toEqual([{ method: "PUT", path: "/alerts/places", body: { overlay: "irl", alerts: [
      { id: 41, expected_revision: 3, expected_record_id: "scene-alert-record", on: false, x: 15, y: 22, sw: 40 }] } }]));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(target("41")).toHaveStyle({ left: "15%", top: "22%" });
    expect(server.alerts[0]!.doc.frame).toEqual({ w: 800, h: 400, x: 10, y: 20, sw: 40 });
    expect(server.alerts[0]!.places![0]!.place).toEqual({ x: 10, y: 20, sw: 40 });
    await waitFor(() => expect(server.reads.filter((path) => path === "/overlays").length).toBe(before + 1));
  });

  it("schickt den Zustand mit, den der Alert dort hat", async () => {
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 60 } }])];
    await openScene("irl");
    await type("41", "Raid Breite %", "80");
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([{ overlay: "irl", alerts: [expect.objectContaining(
      { on: true, x: 0, y: 50, sw: 80 })] }]));
  });

  it("schreibt in der ersten Szene über denselben Weg, auch einen Alert ohne Rahmen", async () => {
    server.alerts = [alertWith(undefined)];
    await openScene("main");
    await type("41", "Raid X %", "7");
    await waitFor(() => expect(server.sent).toEqual([{ method: "PUT", path: "/alerts/places", body: { overlay: "main", alerts: [
      { id: 41, expected_revision: 3, expected_record_id: "scene-alert-record", on: true, x: 7, y: 0, sw: 100 }] } }]));
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "7%" }));
    expect(server.alerts[0]!.doc.frame).toEqual({ ...mainSize, x: 7, y: 0, sw: 100 });
  });

  it("zeigt nur Widgets, die dort liegen, und Topfi nur in seiner Szene", async () => {
    server.widgets = [widget([{ overlay: "irl", place: { x: 50, y: 60, sw: 30 } }])];
    const { show } = await openScene("main");
    expect(rowNames()).toEqual(["Topfi", "Raid"]);
    expect(target("widget:7")).toBeNull();
    expect(target("topfi")).not.toBeNull();
    show("irl");
    await waitFor(() => expect(rowNames()).toEqual(["Wortliste", "Raid"]));
    fireEvent.click(row("widget:7")!);
    expect(target("widget:7")).toHaveStyle({ left: "50%", top: "60%", width: "30%" });
    expect(target("topfi")).toBeNull();
    expect(document.querySelector('[data-scene-label="topfi"]')).toBeNull();
  });

  it("vergleicht und speichert den Platz eines Widgets in dieser Szene", async () => {
    await openScene("irl");
    await type("widget:7", "Wortliste X %", "50");
    expect(server.sent).toEqual([]);
    // Der Platz der ersten Szene ist hier eine Änderung.
    await type("widget:7", "Wortliste X %", "10");
    await waitFor(() => expect(server.sent).toEqual([{ method: "PUT", path: "/widgets/7", body: { overlay: "irl",
      place: { x: 10, y: 60, sw: 30 }, expected_revision: 3, expected_record_id: "record-a" } }]));
    await waitFor(() => expect(target("widget:7")).toHaveAttribute("aria-disabled", "false"));
    fireEvent.keyDown(target("widget:7")!, { key: "ArrowDown", shiftKey: true });
    expect(target("widget:7")).toHaveStyle({ left: "10%", top: "65%" });
    await waitFor(() => expect(server.sent[1]?.body).toMatchObject({ overlay: "irl", place: { x: 10, y: 65, sw: 30 } }));
  });

  it("nennt bei Topfi die Szene, in der die Geste begann", async () => {
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await openScene("irl");
    await waitFor(() => expect(target("topfi")).toHaveAttribute("aria-disabled", "false"));
    drag("topfi", [-100, 0]);
    await waitFor(() => expect(server.sent).toEqual([{ method: "PUT", path: "/topfi", body: { scene_place: { x: 50 },
      expected_scene_place: { x: 60, y: 30, sw: 20 }, expected_overlay: "irl" } }]));
  });

  it("sagt, wie weit Topfi in einer schmaleren Szene nach unten reicht", async () => {
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    server.topfi = { scene_place: { x: 10, y: 0, sw: 40 } };
    await openScene("irl");
    fireEvent.click(await waitFor(() => row("topfi")!));
    expect(await screen.findByText("In dieser Szene reicht Topfi höchstens bis Y 28,9.")).toBeInTheDocument();
    await type("topfi", "Topfi Y %", "60");
    expect(screen.getByLabelText("Topfi Y %")).toHaveValue(28.89);
  });

  it("sagt das in einer Szene in 16:9 nicht", async () => {
    await openScene("main");
    fireEvent.click(row("topfi")!);
    expect(await screen.findByText("Festes Widget, immer quadratisch.")).toBeInTheDocument();
    expect(screen.queryByText(/höchstens bis Y/u)).toBeNull();
  });
});

describe("„An Inhalt anpassen“", () => {
  const crop = () => screen.queryByRole("button", { name: "An Inhalt anpassen: Raid" });

  it("gibt es nur in der ersten Szene", async () => {
    const { show } = await openScene("irl");
    fireEvent.click(row("41")!);
    expect(crop()).toBeNull();
    show("main");
    await waitFor(() => expect(crop()).not.toBeNull());
  });

  it("nennt danach die weiteren Szenen, in denen der Alert an ist", async () => {
    server.scenes = [scene(), irl(), irl({ key: "aus", name: "Aus" })];
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 60 } },
      { overlay: "aus", on: false, place: { x: 0, y: 50, sw: 60 } }])];
    await openScene("main");
    fireEvent.click(crop()!);
    expect(await screen.findByText("Rahmen angepasst. In IRL hat der Alert jetzt eine andere Höhe: Prüfe dort den Platz.")).toBeInTheDocument();
    expect(server.sent.map(({ path }) => path)).toEqual(["/alerts/41"]);
  });

  it("meldet ohne weitere Szene nichts", async () => {
    await openScene("main");
    fireEvent.click(crop()!);
    await waitFor(() => expect(server.alerts[0]!.revision).toBe(4));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(screen.queryByText(/Rahmen angepasst/u)).toBeNull();
  });
});

describe("Offener Entwurf im Alert-Editor", () => {
  function draft(store: EditorStore): void {
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    act(() => {
      store.actions.setDocument(doc, name, { id, recordId, revision }, true);
      store.actions.setName("Entwurf");
    });
  }

  it("bleibt nach dem Verschieben in einer weiteren Szene speicherbar", async () => {
    const { store } = await openScene("irl");
    draft(store);
    await type("41", "Raid X %", "33");
    await waitFor(() => expect(store.getSnapshot().alert.revision).toBe(4));
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false, canUndo: true });
  });

  it("behält seinen Stand, wenn sich der Rahmen geändert hat", async () => {
    const { store } = await openScene("main");
    draft(store);
    await type("41", "Raid X %", "33");
    await waitFor(() => expect(server.alerts[0]!.revision).toBe(4));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(store.getSnapshot().alert.revision).toBe(3);
  });
});

describe("Zwei Personen", () => {
  it.each(["revision_conflict", "record_identity_conflict", "alert_not_found"])("lädt nach %s alle Alerts neu und schreibt nichts", async (error) => {
    await openScene("irl");
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 70, y: 5, sw: 25 } }], { revision: 8 }),
      alertWith(undefined, [], { id: 42, record_id: "other", name: "Neu dazu" })];
    server.refuse = () => { server.refuse = null; return Response.json({ error, id: 41 }, { status: error === "alert_not_found" ? 404 : 409 }); };
    drag("41", [50, 0]);
    expect(await screen.findByText(conflictText)).toBeInTheDocument();
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "70%", top: "5%", width: "25%" }));
    expect(rowNames()).toContain("Neu dazu");
    expect(server.sent).toHaveLength(1);
  });

  it("nennt den Grund, wenn es die Szene nicht mehr gibt, und lädt die Szenen neu", async () => {
    await openScene("irl");
    const before = server.reads.filter((path) => path === "/overlays").length;
    server.refuse = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
    drag("41", [50, 0]);
    expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "10%" }));
    await waitFor(() => expect(server.reads.filter((path) => path === "/overlays").length).toBe(before + 1));
  });

  it("lädt die Szenen auch neu, wenn ein Widget dort nicht mehr platziert werden kann", async () => {
    await openScene("irl");
    const before = server.reads.filter((path) => path === "/overlays").length;
    server.refuse = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
    drag("widget:7", [50, 0]);
    expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(server.reads.filter((path) => path === "/overlays").length).toBeGreaterThan(before));
  });

  it("schreibt Topfi nicht, wenn er während der Rückfrage verlegt wurde", async () => {
    await openScene("main");
    const answer = holdQuestion();
    drag("topfi", [-100, 0]);
    expect(target("topfi")).toHaveStyle({ left: "50%" });
    // Ein anderer Tab: gleiche Prozentwerte, andere Szene.
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await act(async () => { answer(true); });
    expect(await screen.findByText(conflictText)).toBeInTheDocument();
    expect(server.sent.map(({ body }) => body.expected_overlay)).toEqual(["main"]);
    expect(server.topfi.scene_place).toEqual({ x: 60, y: 30, sw: 20 });
    await waitFor(() => expect(target("topfi")).toBeNull());
  });
});

describe("Wechsel der Szene", () => {
  const mainAlert = { left: "10%", top: "20%" };

  /** Je Ziel: eine Geste in „IRL“, wo sie hingehört, und der Platz des Ziels in der ersten Szene. */
  const cases = [
    { id: "41", wanted: { overlay: "irl", alerts: [expect.objectContaining({ x: 15, y: 20, sw: 40 })] }, inMain: mainAlert },
    { id: "widget:7", wanted: expect.objectContaining({ overlay: "irl", place: { x: 55, y: 60, sw: 30 } }) as unknown,
      inMain: { left: "10%", top: "20%" } }
  ];

  it.each(cases)("während der Rückfrage: $id landet in der Szene, in der die Geste begann", async ({ id, wanted, inMain }) => {
    const { show } = await openScene("irl");
    const answer = holdQuestion();
    drag(id, [50, 0]);
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle(inMain));
    await act(async () => { answer(true); });
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([wanted]));
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
  });

  it.each(cases)("während des Speicherns: $id bleibt in der anderen Szene stehen und so lange gesperrt", async ({ id, wanted, inMain }) => {
    let release!: () => void;
    server.gate = new Promise((resolve) => { release = resolve; });
    const { show } = await openScene("irl");
    drag(id, [50, 0]);
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([wanted]));
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle(inMain));
    expect(target(id)).toHaveAttribute("aria-disabled", "true");
    await act(async () => { release(); });
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
    expect(server.sent).toHaveLength(1);
  });

  it.each(cases)("bei ruhenden Pfeiltasten: $id wird in der alten Szene geschrieben", async ({ id, wanted, inMain }) => {
    const { show } = await openScene("irl");
    fireEvent.click(row(id)!);
    fireEvent.keyDown(target(id)!, { key: "ArrowRight", shiftKey: true });
    expect(server.sent).toEqual([]);
    show("main");
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([wanted]));
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
  });

  it("bei ruhenden Pfeiltasten auf Topfi gilt die Szene, in der er da lag", async () => {
    const { show } = await openScene("main");
    fireEvent.click(row("topfi")!);
    fireEvent.keyDown(target("topfi")!, { key: "ArrowLeft", shiftKey: true });
    show("irl");
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([expect.objectContaining(
      { scene_place: { x: 55 }, expected_overlay: "main" })]));
    expect(target("topfi")).toBeNull();
  });

  it.each(["41", "widget:7"])("mitten im Ziehen von %s bricht die Geste ab", async (id) => {
    const { show } = await openScene("irl");
    drag(id, [50, 0], false);
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle({ left: "10%", top: "20%" }));
    pointer("pointermove", target(id)!, 300, 200);
    pointer("pointerup", target(id)!, 300, 200);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(server.sent).toEqual([]);
    expect(target(id)).toHaveStyle({ left: "10%", top: "20%" });
  });

  it("übernimmt eine getippte Zahl nicht in die andere Szene", async () => {
    const { show } = await openScene("irl");
    await type("widget:7", "Wortliste X %", "77", false);
    show("main");
    // Jede Szene beginnt mit eigener Auswahl.
    fireEvent.click(await waitFor(() => row("widget:7")!));
    const input = await screen.findByLabelText("Wortliste X %");
    await waitFor(() => expect(input).toHaveValue(10));
    fireEvent.blur(input);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(server.sent).toEqual([]);
  });
});
