import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { LayerToolbar } from "../../src/dashboard/editor/LayerToolbar";
import { resolveEditorScene, resolveTimedScene }
  from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const doc: AlertDocument = {
  v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 },
  layers: [{ id: "i", name: "Bild", z: 0, type: "image", media_id: 3, media_list: { ids: [3, 4] }, fit: "cover",
    x: 10, y: 10, w: 40, h: 20, opacity: 1, enter: { ...none }, exit: { ...none }, states: ["normal", "neutral"] }]
};

function setup(): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(structuredClone(doc), "Alert", { id: 1, recordId: "r", revision: 1 });
  act(() => { store.actions.setSelectedLayer("i"); });
  renderDashboard(<>
    <LayerToolbar store={store} media={[]} />
    <Inspector store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />
  </>);
  return store;
}

const press = (selector: string): void => { act(() => { fireEvent.click(document.querySelector(selector)!); }); };
const image = (store: EditorStore) => store.getSnapshot().doc!.layers[0]!;

describe("Leiste der gewählten Ebene", () => {
  it("zeigt die Größe nach dem Skalieren und nach Eingaben im Inspector", () => {
    const store = setup();
    const size = (): string => document.querySelector(".toolbar-tag")!.textContent;
    act(() => { store.actions.setGeometry("i", { x: 10, y: 10, w: 55, h: 30 }, { transient: true }); });
    act(() => { store.actions.commitGeometryDrag(); });
    expect(size()).toBe("Bild55,0 × 30,0 %");
    const width = document.querySelector<HTMLInputElement>('[data-property="w"]')!;
    act(() => { fireEvent.change(width, { target: { value: "25" } }); });
    act(() => { fireEvent.blur(width); });
    expect(size()).toBe("Bild25,0 × 30,0 %");
  });

  it("richtet am Rahmen aus und lässt eine gesperrte Ebene stehen", () => {
    const store = setup();
    press('[data-toolbar-align="center-x"]');
    press('[data-toolbar-align="bottom"]');
    expect([image(store).x, image(store).y]).toEqual([30, 80]);
    press('[data-toolbar-action="lock"]');
    expect(document.querySelector<HTMLButtonElement>('[data-toolbar-align="left"]')!.disabled).toBe(true);
  });

  it("schaltet das gezeigte Medium nur in der Vorschau weiter", () => {
    const store = setup();
    const before = structuredClone(store.getSnapshot().doc);
    press('[data-toolbar-action="next-medium"]');
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "i", mediaId: 4 });
    expect(store.getSnapshot().doc).toEqual(before);
  });

  it("zählt ab dem Hauptmedium, auch wenn es nicht vorne in der Liste steht", () => {
    const store = createEditorStore();
    const listed = structuredClone(doc);
    Object.assign(listed.layers[0]!, { type: "video", media_id: 4, media_list: { ids: [3, 4], mode: "shuffle" } });
    store.actions.setDocument(listed, "Alert", { id: 1, recordId: "r", revision: 1 });
    act(() => { store.actions.setSelectedLayer("i"); });
    renderDashboard(<LayerToolbar store={store} media={[]} />);
    expect(document.querySelector("[data-toolbar-medium]")?.textContent).toBe("2/2");
    press('[data-toolbar-action="next-medium"]');
    expect(store.getSnapshot().preview.media).toEqual({ layerId: "i", mediaId: 3 });
  });

  it("setzt Eingang und Ausgang über Kacheln", () => {
    const store = setup();
    press('[data-motion="enter"] input[value="slide"]');
    press('[data-motion="exit"] input[value="fade"]');
    expect([image(store).enter.type, image(store).exit.type]).toEqual(["slide", "fade"]);
  });
});

describe("Extremwerte", () => {
  const text = (scene: ReturnType<typeof resolveEditorScene>) => JSON.stringify(scene);
  const withName: AlertDocument = { ...doc, layers: [{ id: "t", name: "Text", z: 0, type: "text", role: "main", text: "{name} {viewers}",
    font: "Schibsted Grotesk", weight: 700, color: "#000000", align: "left", valign: "middle", max_lines: 1, size_pct: 8,
    stroke: null, shadow: null, bg: null, x: 0, y: 0, w: 100, h: 20, opacity: 1, enter: { ...none }, exit: { ...none }, states: ["normal"] }] };

  it("zeigt sehr lange Namen und große Zahlen nur in der Vorschau", () => {
    const before = JSON.stringify(withName);
    const size = { w: 1920, h: 1080 };
    expect(text(resolveTimedScene(withName, [], size, { type: "channel.raid", state: "normal", media: null, extreme: true }, [])))
      .toContain("Superlanger_Anzeigename_X 99999");
    expect(text(resolveTimedScene(withName, [], size, { type: "channel.raid", state: "normal", media: null }, [])))
      .toContain("Raider42 24");
    expect(JSON.stringify(withName)).toBe(before);
  });
});
