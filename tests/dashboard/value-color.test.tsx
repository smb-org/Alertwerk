import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inspector } from "../../src/dashboard/editor/Inspector";
import { resolveEditorScene } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import { validateComposition } from "../../src/shared/compose";
import type { AlertDocument, TextLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const still = { type: "none", delay_ms: 0, duration_ms: 0 } as const;

function makeDoc(color = "#ffffff", ai = false): AlertDocument {
  return { v: 2, volume: 1, sound_media_id: null, ai: { enabled: ai, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
    layers: [{ id: "t", type: "text", name: "Text", text: "{name} subt im {months}. Monat", role: "main", font: "Schibsted Grotesk",
      weight: 700, size_pct: 6, color, stroke: null, shadow: null, align: "left", valign: "top", max_lines: 2, bg: null,
      x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: still, exit: still, states: ["normal"] }] };
}

function setup(doc: AlertDocument): EditorStore {
  const store = createEditorStore();
  store.actions.setDocument(doc, "Alert", { id: 1, recordId: "r", revision: 1 });
  renderDashboard(<Inspector store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} channelId="1234" />);
  return store;
}

const field = (name: string) => document.querySelector<HTMLInputElement>(`[data-property="${name}"]`);
const text0 = (doc: AlertDocument) => doc.layers[0] as TextLayer;
const text = (store: EditorStore) => store.getSnapshot().doc!.layers[0] as TextLayer;

describe("Zweite Textfarbe im Editor", () => {
  it("lässt sich einschalten, wählen und spurlos ausschalten", () => {
    const doc = makeDoc();
    const store = setup(structuredClone(doc));
    expect(field("value_color.enabled")!.checked).toBe(false);
    expect(field("value_color")).toBeNull();
    fireEvent.click(field("value_color.enabled")!);
    expect(text(store).value_color).toBe("#e9a23b");
    fireEvent.change(field("value_color")!, { target: { value: "#55e5b3" } });
    fireEvent.blur(field("value_color")!);
    expect(text(store).value_color).toBe("#55e5b3");
    fireEvent.click(field("value_color.enabled")!);
    expect(store.getSnapshot().doc).toEqual(doc);
  });

  it("beginnt mit einer Farbe, die sich von der Schriftfarbe abhebt", () => {
    const store = setup(makeDoc("#e9a23b"));
    fireEvent.click(field("value_color.enabled")!);
    expect(text(store).value_color).toBe("#ece9e2");
  });
});

describe("Farbfelder", () => {
  const type = (name: string, value: string): void => {
    fireEvent.change(field(name)!, { target: { value } });
    fireEvent.blur(field(name)!);
  };

  it.each(["color", "value_color"] as const)("ergänzen kurze Farben und übernehmen keine ungültigen: %s", (name) => {
    const doc = makeDoc();
    text0(doc).value_color = "#e9a23b";
    const store = setup(doc);
    type(name, " #Fa3 ");
    expect(text(store)[name]).toBe("#FFaa33");
    type(name, "#fa38");
    expect(text(store)[name]).toBe("#ffaa3388");
    expect(field(name)!.getAttribute("aria-invalid")).toBeNull();
    for (const value of ["rot", "#12345", ""]) {
      type(name, value);
      expect(text(store)[name]).toBe("#ffaa3388");
      expect(field(name)!.getAttribute("aria-invalid")).toBe("true");
    }
    expect(validateComposition(store.getSnapshot().doc).valid).toBe(true);
    type(name, "#112233");
    expect(text(store)[name]).toBe("#112233");
    expect(field(name)!.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("Zweite Textfarbe in der Vorschau", () => {
  const scene = (doc: AlertDocument, override: string | null = null) => {
    (doc.layers[0] as TextLayer).value_color = "#55e5b3";
    const { text: shown = "", inserted } = resolveEditorScene(doc, [], { w: 1920, h: 1080 }, "channel.subscription.message", "normal",
      undefined, undefined, override).layers[0]!;
    return { shown, values: inserted?.ranges.map(([start, end]) => shown.slice(start, end)) };
  };

  it("markiert Beispielwerte, auch im eigenen Text der Regel, aber keinen KI-Text", () => {
    const { shown, values } = scene(makeDoc());
    expect(values).toHaveLength(2);
    expect(shown).toBe(`${values![0]!} subt im ${values![1]!}. Monat`);
    expect(scene(makeDoc(), "Hallo {name}: {message}").values).toEqual([values![0]]);
    expect(scene(makeDoc(), "{ai}").values).toBeUndefined();
    expect(scene(makeDoc("#ffffff", true)).values).toBeUndefined();
  });
});
