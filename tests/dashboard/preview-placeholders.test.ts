import { describe, expect, it } from "vitest";
import { examplePlaceholdersForType, placeholderNames, resolveEditorScene } from "../../src/dashboard/editor/preview";
import { PLACEHOLDERS_BY_EVENT } from "../../src/shared/catalog";
import { sceneAlert } from "./scene-test-utils";
import { EVENT_TYPES } from "../../src/shared/types";

describe("example placeholders", () => {
  it("fill every placeholder in the editor, whatever the event", () => {
    const values = examplePlaceholdersForType("channel.cheer");
    expect(values.viewers).toBe("24");
    expect(values.count).toBe("12");
  });

  it("fill only what the event fills live when previewing a rule", () => {
    const cheer = examplePlaceholdersForType("channel.cheer", true);
    expect(cheer.amount).not.toBe("");
    expect(cheer.message).not.toBe("");
    // Ein Raid-Alert unter einer Cheer-Regel: `{viewers}` bleibt leer wie live.
    expect(cheer.viewers).toBe("");
    expect(cheer.category).toBe("");
    expect(cheer.count).toBe("");
    const raid = examplePlaceholdersForType("channel.raid", true);
    expect(raid.viewers).toBe("24");
    expect(raid.amount).not.toBe("");
    expect(raid.message).toBe("");
  });

  it("shows the months a test of the same event sends", () => {
    for (const onlyLive of [true, false]) {
      expect(examplePlaceholdersForType("channel.subscribe", onlyLive)).toMatchObject({ months: "1", duration_months: "1" });
      expect(examplePlaceholdersForType("channel.subscription.message", onlyLive))
        .toMatchObject({ months: "6", duration_months: "1" });
    }
  });

  it("never fills a name the catalog does not list for the event", () => {
    for (const type of EVENT_TYPES) {
      const filled = Object.entries(examplePlaceholdersForType(type, true))
        .filter(([key, value]) => value !== "" && key !== "ai" && key !== "event" && key !== "channel").map(([key]) => key);
      expect(filled.sort(), type).toEqual([...PLACEHOLDERS_BY_EVENT[type]].sort());
    }
  });

  it("offers the editor chips the catalog lists", () => {
    for (const type of EVENT_TYPES) {
      const chips = placeholderNames(type).filter((name) => name !== "event" && name !== "channel" && name !== "ai");
      expect(chips, type).toEqual([...PLACEHOLDERS_BY_EVENT[type]]);
    }
  });
});

describe("scene of a rule preview", () => {
  function mainText(type: string, onlyLive: boolean): string | undefined {
    const alert = sceneAlert();
    const main = alert.doc.layers[0]!;
    if (main.type !== "text") throw new Error("Fixture must contain a text layer.");
    main.text = "{viewers} Zuschauer, {amount} Bits";
    const scene = resolveEditorScene(alert.doc, [], { w: 1920, h: 1080 }, type, "normal", undefined, undefined, null, onlyLive);
    return scene.layers.find((layer) => layer.id === "main")?.text;
  }

  it("leaves a placeholder of another event empty, as live", () => {
    expect(mainText("channel.cheer", true)).toBe("Zuschauer, 100 Bits");
  });

  it("keeps filling every placeholder elsewhere", () => {
    expect(mainText("channel.cheer", false)).toBe("24 Zuschauer, 100 Bits");
  });
});
