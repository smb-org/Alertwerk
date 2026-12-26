import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { LayerList } from "../../src/dashboard/editor/LayerList";
import { Timeline } from "../../src/dashboard/editor/Timeline";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const common = { x: 10, y: 10, w: 40, h: 20, opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] as ("normal" | "neutral")[] };
const text: CompositionLayer = { ...common, id: "t", name: "Titel", z: 0, type: "text", text: "Hallo", role: "main",
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left",
  valign: "middle", max_lines: 2, bg: null };
const video: CompositionLayer = { ...common, id: "v", name: "Clip", z: 1, type: "video", media_id: 3, audio: true,
  loop: false, fit: "cover" };
const media: EditorMedia[] = [{ id: 3, kind: "video", name: "jubel.webm", mime: "video/webm", bytes: 1, duration_ms: 12_000, url: "/m/3" }];

function makeDoc(layers: CompositionLayer[] = [text, video], exact = false): AlertDocument {
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: exact ? { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true } : { mode: "media", min_ms: 4_000, max_ms: 15_000 },
    layers
  };
}

function setup(doc = makeDoc(), alertId: number | null = 1): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", alertId === null ? {} : { id: alertId, recordId: "r", revision: 1 });
  renderDashboard(<>
    <LayerList store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} onPreviewTypeChange={() => undefined} />
    <Timeline store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} />
    <Inspector store={store} media={media} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />
  </>);
  return store;
}

const tab = (name: "Ebene" | "Alert"): HTMLButtonElement => screen.getByRole("tab", { name }) as HTMLButtonElement;
const panel = (name: "layer" | "alert"): HTMLElement => document.querySelector<HTMLElement>(`[data-editor-panel="${name}"]`)!;
const selected = (): string => screen.getAllByRole("tab").find((item) => item.getAttribute("aria-selected") === "true")!.textContent!;
const click = (element: Element): void => { act(() => { fireEvent.click(element); }); };
const field = <T extends HTMLElement = HTMLInputElement>(name: string): T => document.querySelector<T>(`[data-property="${name}"]`)!;
const scroller = (): HTMLElement => document.querySelector<HTMLElement>("[data-properties]")!;

describe("Reiter „Ebene“ und „Alert“", () => {
  it("replaces heading and fold-out block by a labelled tablist with two panels in one scroll area", () => {
    setup();
    const list = screen.getByRole("tablist", { name: "Eigenschaften" });
    expect([...list.querySelectorAll('[role="tab"]')].map((item) => item.textContent)).toEqual(["Ebene", "Alert"]);
    expect(scroller().contains(list)).toBe(false);
    expect(document.querySelector("details")?.textContent ?? "").not.toContain("Alert-Einstellungen");
    expect(document.querySelector("[data-property-heading]")).toBeNull();
    expect(document.querySelectorAll("[data-properties]")).toHaveLength(1);
    expect(panel("layer").parentElement).toBe(scroller());
    expect(panel("alert").parentElement).toBe(scroller());
    expect(tab("Ebene").getAttribute("aria-controls")).toBe(panel("layer").id);
    expect(tab("Alert").getAttribute("aria-controls")).toBe(panel("alert").id);
    expect(screen.getByRole("tabpanel", { name: "Titel" })).toBe(panel("layer"));
    expect(panel("alert").hidden).toBe(true);
    click(tab("Alert"));
    expect(screen.getByRole("tabpanel", { name: "Alert" })).toBe(panel("alert"));
    expect(panel("layer").hidden).toBe(true);
    expect(panel("layer").querySelector('[data-property="name"]')).not.toBeNull();
  });

  it("moves with arrows, Home and End and keeps only the selected tab in the tab order", () => {
    setup();
    tab("Ebene").focus();
    for (const [key, expected] of [["ArrowRight", "Alert"], ["ArrowRight", "Ebene"], ["ArrowLeft", "Alert"],
      ["Home", "Ebene"], ["End", "Alert"]] as const) {
      act(() => { fireEvent.keyDown(document.activeElement!, { key }); });
      expect(selected()).toBe(expected);
      expect(document.activeElement).toBe(tab(expected));
      expect(tab(expected).tabIndex).toBe(0);
      expect(tab(expected === "Ebene" ? "Alert" : "Ebene").tabIndex).toBe(-1);
    }
  });

  it("returns to Ebene when a layer is chosen in list or timeline, also the chosen one, and leaves the focus", () => {
    const store = setup();
    const chosen = store.getSnapshot().selectedLayerId!;
    const targets = [
      () => document.querySelector(`[data-layer-list] [data-layer-id="${chosen}"] [data-layer-action="select"]`)!,
      () => document.querySelector('[data-layer-list] [data-layer-id="v"] [data-layer-action="select"]')!,
      () => document.querySelector(`[data-timeline-track="${chosen}"]`)!
    ];
    for (const target of targets) {
      click(tab("Alert"));
      const focused = document.querySelector<HTMLElement>("[data-editor-play]")!;
      focused.focus();
      click(target());
      expect(selected()).toBe("Ebene");
      expect(document.activeElement).toBe(focused);
    }
  });

  it("opens Alert for a new alert and Ebene for a stored one; saving, undo and redo keep the tab", () => {
    const store = setup(makeDoc(), null);
    expect(selected()).toBe("Alert");
    act(() => {
      const doc = store.getSnapshot().doc!;
      store.actions.acknowledgeSaved(doc, "Alert", "Alert", { id: 7, recordId: "n", revision: 1 });
    });
    expect(selected()).toBe("Alert");
    act(() => { store.actions.mutate((doc) => { doc.volume = 0.5; }); });
    act(() => { store.actions.setPanelTab("layer"); });
    act(() => { store.actions.undo(); });
    expect(selected()).toBe("Ebene");
    act(() => { store.actions.setPanelTab("alert"); });
    act(() => { store.actions.redo(); });
    expect(selected()).toBe("Alert");
    act(() => { store.actions.setDocument(makeDoc(), "Alert", { id: 7, recordId: "n", revision: 2 }); });
    expect(selected()).toBe("Ebene");
  });

  it("says that no layer is chosen", () => {
    setup(makeDoc([]));
    expect(panel("layer").textContent).toBe("Keine Ebene gewählt. Links eine Ebene auswählen oder hinzufügen.");
    expect(tab("Ebene").getAttribute("aria-selected")).toBe("true");
    expect(panel("layer").getAttribute("aria-labelledby")).toBe(tab("Ebene").id);
  });

  it("changes the sound without a chosen layer", () => {
    const store = setup(makeDoc([]));
    store.actions.mutate((doc) => { doc.sound_media_id = 9; });
    act(() => { fireEvent.change(field("sound_media_id"), { target: { value: "" } }); });
    expect(store.getSnapshot().doc!.sound_media_id).toBeNull();
  });

  it("does not make the alert dirty", () => {
    const store = setup();
    click(tab("Alert"));
    click(tab("Ebene"));
    expect(store.getSnapshot().dirty).toBe(false);
    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it("takes over an open value when the tab is changed by click or keyboard", () => {
    const store = setup();
    const type = (value: string): void => {
      const input = field("name");
      act(() => { input.focus(); });
      act(() => { fireEvent.change(input, { target: { value } }); });
      expect(store.getSnapshot().doc!.layers.find((layer) => layer.id === "t")!.name).not.toBe(value);
    };
    const name = (): string => store.getSnapshot().doc!.layers.find((layer) => layer.id === "t")!.name;
    type("Per Klick");
    click(tab("Alert"));
    expect(name()).toBe("Per Klick");
    click(tab("Ebene"));
    type("Per Taste");
    act(() => { tab("Ebene").focus(); });
    act(() => { fireEvent.keyDown(tab("Ebene"), { key: "ArrowRight" }); });
    expect(name()).toBe("Per Taste");
  });

  it("remembers the scroll position of each tab", () => {
    setup();
    const scrollTo = (top: number): void => { scroller().scrollTop = top; act(() => { fireEvent.scroll(scroller()); }); };
    scrollTo(120);
    click(tab("Alert"));
    expect(scroller().scrollTop).toBe(0);
    scrollTo(40);
    click(tab("Ebene"));
    expect(scroller().scrollTop).toBe(120);
    click(tab("Alert"));
    expect(scroller().scrollTop).toBe(40);
  });

  it("stays on Alert when the main text is created, a preset inserted or an example imported", () => {
    const store = setup(makeDoc([video]), null);
    click(document.querySelector("[data-alert-text-create]")!);
    expect(store.getSnapshot().doc!.layers).toHaveLength(2);
    expect(selected()).toBe("Alert");
    const choose = (selector: string, value: string): void => {
      (document.querySelector(selector) as unknown as HTMLInputElement).value = value;
    };
    const values = (selector: string): string[] => [...document.querySelectorAll(`${selector} option`)]
      .map((option) => option.getAttribute("value") ?? "").filter(Boolean);
    for (const value of values("[data-editor-preset]")) {
      choose("[data-editor-preset]", value);
      click(document.querySelector("[data-preset-insert]")!);
      if (store.getSnapshot().doc!.layers.length > 2) break;
    }
    expect(store.getSnapshot().doc!.layers).toHaveLength(3);
    expect(selected()).toBe("Alert");
    const before = store.getSnapshot().doc!.layers.map((layer) => layer.id);
    choose("[data-starter-composition]", values("[data-starter-composition]")[0]!);
    click(document.querySelector("[data-starter-import]")!);
    expect(store.getSnapshot().doc!.layers.map((layer) => layer.id)).not.toEqual(before);
    expect(selected()).toBe("Alert");
  });

  it("shows every alert setting only under Alert, the time for stills exactly once", () => {
    const store = setup(makeDoc([text, video], true));
    store.actions.mutate((doc) => { doc.tts.enabled = true; doc.ai.enabled = true; });
    for (const id of ["t", "v", null]) {
      act(() => { store.actions.setSelectedLayer(id); });
      for (const name of ["ai.enabled", "ai.prompt", "volume", "sound_media_id", "duration.mode", "duration.still_s",
        "tts.enabled", "tts.voice", "tts.read_user_text", "tts.text"]) {
        expect(document.querySelectorAll(`[data-property="${name}"]`), name).toHaveLength(1);
        expect(panel("alert").contains(field(name)), name).toBe(true);
      }
      expect(panel("alert").querySelector("[data-alert-text]")).not.toBeNull();
    }
  });

  it("explains under the text field how a rule replaces it", () => {
    setup();
    expect(panel("alert").querySelector(".alert-text-help")!.textContent).toBe(
      "Jede Regel kann einen eigenen Text haben: Regel → „Erweitert“ → „Eigener Text“. Er ersetzt den angezeigten und den gesprochenen Text.");
  });
});

describe("Scrollposition und leerer Reiter", () => {
  const scrollBoth = (): void => {
    for (const [name, top] of [["Ebene", 40], ["Alert", 90]] as const) {
      click(tab(name));
      act(() => { scroller().scrollTop = top; fireEvent.scroll(scroller()); });
    }
  };
  const positions = (): number[] => (["Ebene", "Alert"] as const).map((name) => { click(tab(name)); return scroller().scrollTop; });

  it.each([
    ["another alert is opened", { id: 2, recordId: "s", revision: 1 }],
    ["a new alert is created", {}]
  ])("forgets the positions when %s", (_name, identity) => {
    const store = setup();
    scrollBoth();
    act(() => { store.actions.setDocument(makeDoc(), "Zweiter", identity); });
    expect(positions()).toEqual([0, 0]);
  });

  it("forgets the positions when a second new alert follows a new one", () => {
    const store = setup(makeDoc(), null);
    scrollBoth();
    act(() => { store.actions.setDocument(makeDoc(), "Noch einer", {}); });
    expect(positions()).toEqual([0, 0]);
  });

  it("keeps them on the first save and when the same alert is loaded again", () => {
    const store = setup(makeDoc(), null);
    scrollBoth();
    const saved = { id: 7, recordId: "n", revision: 1 };
    act(() => { store.actions.acknowledgeSaved(makeDoc(), "Alert", "Alert", saved); });
    expect(positions()).toEqual([40, 90]);
    act(() => { store.actions.setDocument(makeDoc(), "Alert", { ...saved, revision: 2 }); });
    expect(positions()).toEqual([40, 90]);
  });

  it("puts the empty layer panel into the tab order, and only the empty one", () => {
    const store = setup();
    expect(panel("layer").hasAttribute("tabindex")).toBe(false);
    act(() => { store.actions.setSelectedLayer(null); });
    expect(panel("layer").tabIndex).toBe(0);
    expect(panel("layer").textContent).toContain("Keine Ebene gewählt.");
  });
});

describe("Ebenenliste beim Tippen", () => {
  it("scrollt bei Eingaben nicht und bei einer Auswahl nur die Liste", async () => {
    const page = vi.fn();
    HTMLElement.prototype.scrollIntoView = page;
    const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => { run(0); return 0; });
    const store = setup();
    act(() => { store.actions.setEditorOpen(true); store.actions.setSelectedLayer(text.id); });
    frames.mockClear();
    act(() => { store.actions.mutate((next) => { Object.assign(next.layers[0]!, { text: "neu" }); }); });
    expect(frames).not.toHaveBeenCalled();
    act(() => { store.actions.setSelectedLayer(video.id); });
    expect(frames).toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    frames.mockRestore();
  });
});
