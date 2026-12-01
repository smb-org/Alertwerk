import { describe, expect, it } from "vitest";
import { createEditorStore } from "../../src/dashboard/editor/store";
import { sceneAlert } from "./scene-test-utils";

describe("Szenenplatzierungs-History", () => {
  it("keeps a saved scene frame when undoing an alert document edit", () => {
    const doc = sceneAlert({ doc: { ...sceneAlert().doc,
      frame: { w: 1920, h: 1080, x: 18, y: 7, sw: 80 } } }).doc;
    const store = createEditorStore({ doc, name: "Raid", alert: { id: 41, recordId: "alert-record", revision: 3 } });
    store.actions.mutate((draft) => { draft.layers[0]!.x = 24; });

    expect(store.actions.undo()).toBe(true);
    expect(store.getSnapshot().doc?.frame).toEqual({ w: 1920, h: 1080, x: 18, y: 7, sw: 80 });
  });
});
