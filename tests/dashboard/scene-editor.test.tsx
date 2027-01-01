import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as editorPreview from "../../src/dashboard/editor/preview";
import { alertWith, contents, drag, irl, mainSize, openScene, pointer, row, rowNames, save, saveState, scene, server, startServer, target,
  type, widget } from "./scene-editor-utils";
import type { WidgetView } from "../../src/shared/widgets";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const raid = { id: 41, record_id: "scene-alert-record" };

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Plätze einer weiteren Szene", () => {
  it("zeichnet einen Alert ohne eigenen Rahmen mit der Leinwand der ersten Szene", async () => {
    server.alerts = [alertWith(undefined, [{ overlay: "irl", on: true, place: { x: 5, y: 40, sw: 90 } }])];
    const resolve = vi.spyOn(editorPreview, "resolveEditorScene");
    await openScene("irl");
    fireEvent.click(row("41")!);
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
    // Dort ist er aus: Nur sein Umriss steht da.
    act(() => row("41")!.focus());
    expect(target("41")).toHaveStyle({ left: "10%", top: "20%", width: "40%" });
  });

  it("speichert den Platz nur dort und lässt die erste Szene stehen", async () => {
    await openScene("irl");
    drag("41", [50, 10]);
    await save();
    expect(server.sent).toEqual([{ method: "PUT", path: "/overlays/irl/content",
      body: { alerts: [{ ...raid, x: { from: 10, to: 15 }, y: { from: 20, to: 22 } }] } }]);
    expect(target("41")).toHaveStyle({ left: "15%", top: "22%" });
    expect(server.alerts[0]!.doc.frame).toEqual({ w: 800, h: 400, x: 10, y: 20, sw: 40 });
    expect(server.alerts[0]!.places).toEqual([{ overlay: "main", on: true, place: { x: 10, y: 20, sw: 40 } },
      { overlay: "irl", on: false, place: { x: 15, y: 22, sw: 40 } }]);
  });

  it("lässt den Zustand, den der Alert dort hat", async () => {
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 60 } }])];
    await openScene("irl");
    await type("41", "Raid Breite %", "80");
    await save();
    expect(contents()).toEqual([{ alerts: [{ ...raid, sw: { from: 60, to: 80 } }] }]);
    expect(server.alerts[0]!.places!.at(-1)).toEqual({ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 80 } });
  });

  it("speichert in der ersten Szene auch einen Alert ohne Rahmen", async () => {
    server.alerts = [alertWith(undefined)];
    await openScene("main");
    await type("41", "Raid X %", "7");
    await save();
    expect(contents()).toEqual([{ alerts: [{ ...raid, x: { from: 0, to: 7 } }] }]);
    expect(target("41")).toHaveStyle({ left: "7%" });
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
    act(() => row("widget:7")!.focus());
    expect(target("widget:7")).toHaveStyle({ left: "50%", top: "60%", width: "30%" });
    expect(target("topfi")).toBeNull();
    expect(document.querySelector('[data-scene-label="topfi"]')).toBeNull();
  });

  it("vergleicht und speichert den Platz eines Widgets in dieser Szene", async () => {
    await openScene("irl");
    await type("widget:7", "Wortliste X %", "50");
    expect(saveState()).toBe("Alle Änderungen gespeichert");
    // Der Platz der ersten Szene ist hier eine Änderung.
    await type("widget:7", "Wortliste X %", "10");
    fireEvent.keyDown(target("widget:7")!, { key: "ArrowDown", shiftKey: true });
    expect(target("widget:7")).toHaveStyle({ left: "10%", top: "65%" });
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", x: { from: 50, to: 10 }, y: { from: 60, to: 65 } }] }]);
    expect(server.widgets[0]!.places).toEqual([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 10, y: 65, sw: 30 } }]);
  });

  it("speichert Topfi mit der Szene, in der er liegt", async () => {
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await openScene("irl");
    await waitFor(() => expect(target("topfi")).toHaveAttribute("aria-disabled", "false"));
    drag("topfi", [-100, 0]);
    await save();
    expect(server.sent).toEqual([{ method: "PUT", path: "/overlays/irl/content", body: { topfi: { x: { from: 60, to: 50 } } } }]);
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

describe("Offener Entwurf im Alert-Editor", () => {
  it("bleibt nach dem Verschieben in einer weiteren Szene speicherbar", async () => {
    const { store } = await openScene("irl");
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); store.actions.setName("Entwurf"); });
    await type("41", "Raid X %", "33");
    await save();
    expect(store.getSnapshot().alert.revision).toBe(4);
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false, canUndo: true });
  });
});

describe("Zwei Personen", () => {
  it.each(["revision_conflict", "record_identity_conflict", "widget_not_placed"])("lädt nach %s alles neu und speichert nichts", async (error) => {
    await openScene("irl");
    server.alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 70, y: 5, sw: 25 } }], { revision: 8 }),
      alertWith(undefined, [{ overlay: "irl", on: true, place: null }], { id: 42, record_id: "other", name: "Neu dazu" })];
    server.refuse = () => { server.refuse = null; return Response.json({ error, kind: "alert", id: 41 }, { status: 409 }); };
    drag("41", [50, 0]);
    await save();
    expect(screen.getByText(/„Raid“ wurde inzwischen geändert\. Nichts ist gespeichert\./u)).toBeInTheDocument();
    // Was ich bewegt habe, gilt weiter; alles andere kommt vom Server.
    expect(target("41")).toHaveStyle({ left: "15%", top: "5%", width: "25%" });
    expect(rowNames()).toContain("Neu dazu");
    expect(server.sent).toHaveLength(1);
  });

  it("fragt, was gilt, wenn Topfi inzwischen in einer anderen Szene liegt", async () => {
    await openScene("main");
    drag("topfi", [-100, 0]);
    expect(target("topfi")).toHaveStyle({ left: "50%" });
    // Ein anderer Tab: gleiche Prozentwerte, andere Szene.
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await save();
    expect(screen.getByText("„Topfi“ wurde inzwischen geändert. Nichts ist gespeichert. Entscheide über der Bühne, was gilt.")).toBeInTheDocument();
    expect(screen.getByText("Topfi liegt jetzt in IRL")).toBeInTheDocument();
    expect(server.topfi.scene_place).toEqual({ x: 60, y: 30, sw: 20 });
    expect(target("topfi")).toBeNull();
    expect(saveState()).toBe("Ungespeichert: Gaming");
    fireEvent.click(screen.getByRole("button", { name: "Stand von nebenan übernehmen" }));
    await waitFor(() => expect(saveState()).toBe("Alle Änderungen gespeichert"));
  });
});

describe("Wechsel der Szene", () => {
  it.each(["41", "widget:7"])("während des Speicherns: %s steht in der anderen Szene an ihrem Platz und ist so lange gesperrt", async (id) => {
    let release!: () => void;
    server.gate = new Promise((resolve) => { release = resolve; });
    const { show } = await openScene("irl");
    drag(id, [50, 0]);
    fireEvent.click(document.querySelector("[data-page-save]")!);
    await waitFor(() => expect(server.sent.map(({ path }) => path)).toEqual(["/overlays/irl/content"]));
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle({ left: "10%", top: "20%" }));
    expect(target(id)).toHaveAttribute("aria-disabled", "true");
    await act(async () => { release(); });
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle({ left: "10%", top: "20%" });
    expect(server.sent).toHaveLength(1);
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

describe("Fremde Seite in der Szene", () => {
  const page = (patch: Partial<WidgetView> = {}) => widget([{ overlay: "main", place: { x: 10, y: 20, sw: 25 } }], {
    kind: "web_page", name: "Spendenziel", settings: { v: 1, w: 800, h: 600 } as WidgetView["settings"], chat: "not_needed",
    address_host: "widget.example", address_revision: 3, live: { shown_at: 1, hide_at: 2, notice: null }, ...patch });
  const texts = () => [...target("widget:7")!.querySelectorAll(".scene-widget-page > span")].map((line) => line.textContent);

  it("steht als Platzhalter mit Name und Host da, auch eingeblendet, ohne Rahmen", async () => {
    server.widgets = [page()];
    await openScene("main");
    const box = target("widget:7")!;
    expect(box).toHaveStyle({ left: "10%", top: "20%", width: "25%" });
    expect(Number.parseFloat(box.style.aspectRatio)).toBeCloseTo(800 / 600, 5);
    expect(texts()).toEqual(["Spendenziel", "widget.example"]);
    expect([...box.querySelectorAll(".scene-widget-page > span")].map((line) => line.getAttribute("title")))
      .toEqual(["Spendenziel", "widget.example"]);
    expect(box.querySelector(".scene-frame-name")).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("sagt ohne Adresse, dass sie fehlt", async () => {
    server.widgets = [page({ address_host: null, address_revision: null })];
    await openScene("main");
    fireEvent.click(row("widget:7")!);
    expect(texts()).toEqual(["Spendenziel", "Adresse fehlt"]);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("ist ausgeschaltet ein Umriss mit Schild, ohne Platzhalter", async () => {
    server.widgets = [page({ live: null, shown_in: [] })];
    await openScene("main");
    act(() => row("widget:7")!.focus());
    expect(target("widget:7")).toHaveClass("is-ghost");
    expect(texts()).toEqual([]);
    expect(target("widget:7")!.querySelector(".scene-frame-name")).toHaveTextContent("Spendenziel · aus");
  });

  it("lässt sich wie jedes Widget ziehen und speichern", async () => {
    server.widgets = [page()];
    await openScene("main");
    drag("widget:7", [50, 0]);
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", x: { from: 10, to: 15 } }] }]);
    expect(texts()).toEqual(["Spendenziel", "widget.example"]);
  });
});
