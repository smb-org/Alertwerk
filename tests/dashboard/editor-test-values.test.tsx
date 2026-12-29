import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import { previewSpeech, previewTestFields, resolveTimedScene } from "../../src/dashboard/editor/preview";
import { createEditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument } from "../../src/shared/types";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const RESUB = "channel.subscription.message";
const size = { w: 1920, h: 1080 };

/** Zeigt und spricht „Mara ist da!“, beim Resub dazu die Nachricht. */
function voiceDoc(): AlertDocument {
  const { doc } = sceneAlert();
  return { ...doc, tts: { ...doc.tts, enabled: true, read_user_text: true } };
}

const openStore = () => {
  const store = createEditorStore();
  store.actions.setDocument(voiceDoc(), "Alert", { id: 1, recordId: "r", revision: 1 });
  store.actions.setPreview({ type: RESUB });
  store.actions.setEditorOpen(true);
  return store;
};

describe("Testwerte in der Vorschau", () => {
  const show = (preview: Partial<Parameters<typeof resolveTimedScene>[3]>) => {
    const all = { type: RESUB, state: "normal" as const, media: null, ...preview };
    const doc = voiceDoc();
    const scene = resolveTimedScene(doc, [], size, all, []);
    return { stage: scene.layers.map((layer) => layer.text ?? "").join(" "),
      spoken: previewSpeech(scene, doc, { ...all, blockTerms: [] }).parts.map(({ text }) => text).join(" ") };
  };
  const testValues = { [RESUB]: { user_name: "Kim", "message.text": "Servus" }, "channel.raid": { from_broadcaster_user_name: "Tom" } };

  it("zeigt und spricht dieselben Werte, je Ereignisart", () => {
    expect(show({ testValues })).toEqual({ stage: expect.stringContaining("Kim ist da!") as string, spoken: "Kim ist da! Servus" });
    expect(show({ testValues, type: "channel.raid" }).spoken).toBe("Tom ist da!");
    expect(show({ testValues, type: "channel.follow" }).spoken).toBe("Mara ist da!");
  });

  it("überschreibt sie mit „Extremwerte“ nur in der Vorschau", () => {
    const shown = show({ testValues, extreme: true });
    for (const text of [shown.stage, shown.spoken]) {
      expect(text).toContain("Superlanger_Anzeigename_X ist da!");
      expect(text).not.toContain("Kim");
    }
    expect(previewTestFields(RESUB, testValues)).toMatchObject({ user_name: "Kim", "message.text": "Servus" });
    expect(previewTestFields("channel.follow", testValues)).toBeUndefined();
  });
});

describe("Testwerte im Editor-Zustand", () => {
  it("zählen nicht als Änderung und überstehen Rückgängig", () => {
    const store = openStore();
    store.actions.setPreview({ testValues: { [RESUB]: { user_name: "Kim" } } });
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
    store.actions.mutate((doc) => { doc.volume = 0.1; });
    store.actions.undo();
    expect(store.getSnapshot()).toMatchObject({ dirty: false, preview: { testValues: { [RESUB]: { user_name: "Kim" } } } });
  });

  it("bleiben beim Neuladen desselben Alerts und gehen mit einem anderen", () => {
    const store = openStore();
    store.actions.setPreview({ testValues: { [RESUB]: { user_name: "Kim" } } });
    store.actions.setDocument(voiceDoc(), "Alert", { id: 1, recordId: "r", revision: 2 });
    expect(store.getSnapshot().preview.testValues).toEqual({ [RESUB]: { user_name: "Kim" } });
    store.actions.setDocument(voiceDoc(), "Anderer", { id: 2, recordId: "s", revision: 1 });
    expect(store.getSnapshot().preview.testValues).toEqual({});
  });
});

describe("Testwerte-Fenster im Alert-Editor", () => {
  let spoken: string[] = [];
  beforeEach(() => {
    spoken = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const { text } = JSON.parse(String(init.body)) as { text: string };
      spoken.push(text);
      return Promise.resolve(Response.json({ url: `/tts/${String(spoken.length)}`, ms: 1_000 }));
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function setup() {
    const store = openStore();
    renderDashboard(<AlertEditor store={store} media={[]} voices={[]} channelId="fixture" onClose={() => undefined}
      onOpenScene={() => undefined} onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined}
      onReloadConfig={() => undefined} alertReloading={false} configReloading={false} testSending={false}
      onSendTest={() => undefined} savedSceneSize={size} sceneSizeDraft={false} backgroundPending={false}
      onBackgroundChange={() => undefined} />);
    return store;
  }
  const openDialog = () => {
    const button = screen.getByRole("button", { name: "Testwerte einstellen" });
    button.focus();
    fireEvent.click(button);
    return screen.getByRole("dialog");
  };
  const name = () => screen.getByRole("textbox", { name: "Name" });
  const type = (value: string) => { fireEvent.change(name(), { target: { value } }); };
  const press = (label: string) => { fireEvent.click(screen.getByRole("button", { name: label })); };
  const stage = () => document.querySelector("[data-canvas]")!.textContent;
  const example = () => document.querySelector("[data-alert-text-preview]")!.textContent;
  const settle = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

  it("steht neben dem Testknopf, zeigt die Vorgaben der Ereignisart und kein Anonym", () => {
    setup();
    expect(document.querySelector("[data-editor-test-send]")!.nextElementSibling)
      .toBe(screen.getByRole("button", { name: "Testwerte einstellen" }));
    openDialog();
    expect(screen.getByRole("heading", { name: "Testwerte: Resub" })).toBeInTheDocument();
    expect(name()).toHaveAttribute("placeholder", "Mara");
    expect(screen.getByRole("button", { name: "Zurücksetzen" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /anonym/iu })).toBeNull();
  });

  it("fehlt bei einer Ereignisart, deren Werte der Alert nicht zeigen kann", () => {
    const store = setup();
    const button = () => screen.queryByRole("button", { name: "Testwerte einstellen" });
    for (const [type, offered] of [["alertwerk.test", false], ["channel.chat.message", true], ["alertwerk.follow_wave", true]] as const) {
      act(() => { store.actions.setPreview({ type }); });
      expect(button() !== null, type).toBe(offered);
    }
  });

  it("übernimmt die Werte bei „Zurück“ im Browser", () => {
    setup();
    openDialog();
    type("Kim");
    fireEvent.popState(window);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stage()).toContain("Kim ist da!");
  });

  it("übernimmt sie, bevor ein früherer Listener die Ansicht wechselt", () => {
    const store = setup();
    // Wie `useViewHistory`: hängt schon vor dem Fenster am Verlauf. Im Browser kann es nach ihm schon weg sein.
    let taken: unknown;
    const leave = () => { taken = store.getSnapshot().preview.testValues; store.actions.setEditorOpen(false); };
    window.addEventListener("popstate", leave);
    try {
      openDialog();
      type("Kim");
      fireEvent.popState(window);
    } finally { window.removeEventListener("popstate", leave); }
    expect(taken).toEqual({ [RESUB]: { user_name: "Kim" } });
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("übernimmt die Werte beim Schließen für Bühne und Beispieltext", () => {
    const store = setup();
    openDialog();
    type("Kim");
    expect(stage()).toContain("Mara ist da!");
    press("Fertig");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stage()).toContain("Kim ist da!");
    expect(example()).toContain("Kim ist da!");
    expect(store.getSnapshot()).toMatchObject({ dirty: false, canUndo: false });
    openDialog();
    press("Zurücksetzen");
    press("Fertig");
    expect(stage()).toContain("Mara ist da!");
  });

  it("behält die Werte je Ereignisart", () => {
    const store = setup();
    openDialog(); type("Kim"); press("Fertig");
    act(() => { store.actions.setPreview({ type: "channel.raid" }); });
    expect(stage()).toContain("Raider42 ist da!");
    openDialog();
    expect(name()).toHaveValue("");
    type("Tom"); press("Fertig");
    expect(stage()).toContain("Tom ist da!");
    act(() => { store.actions.setPreview({ type: RESUB }); });
    expect(stage()).toContain("Kim ist da!");
  });

  it("holt bei laufender Schleife erst nach dem Schließen eine neue Stimme, und nur eine", async () => {
    const store = setup();
    act(() => { store.actions.setPreview({ sound: true, loop: true }); });
    act(() => { document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click(); });
    await settle(10_000);
    expect(spoken).toEqual(["Mara ist da! Hallo zusammen!"]);
    openDialog();
    for (const value of ["K", "Ki", "Kim"]) { type(value); await settle(20_000); }
    expect(spoken).toHaveLength(1);
    press("Fertig");
    await settle(20_000);
    expect(spoken).toEqual(["Mara ist da! Hallo zusammen!", "Kim ist da! Hallo zusammen!"]);
  });

  it("lässt Editor-Tasten nicht durch; Escape schließt nur das Fenster und gibt den Fokus zurück", () => {
    const store = setup();
    const dialog = openDialog();
    const before = store.getSnapshot().doc;
    const reset = screen.getByRole("button", { name: "Zurücksetzen" });
    for (const key of ["Delete", "ArrowLeft", " ", "Escape"]) fireEvent.keyDown(reset, { key });
    fireEvent.keyDown(reset, { key: "z", ctrlKey: true });
    expect(store.getSnapshot().doc).toBe(before);
    expect(store.getSnapshot().preview.playing).toBe(false);
    type("Kim");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.getSnapshot().editorOpen).toBe(true);
    expect(stage()).toContain("Kim ist da!");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Testwerte einstellen" }));
  });

  it("schließt das Fenster mit dem Editor", () => {
    const store = setup();
    openDialog();
    act(() => { store.actions.setEditorOpen(false); });
    expect(document.querySelector("dialog")).toBeNull();
  });
});
