import { describe, expect, it } from "vitest";
import { composeAlertScene } from "../../src/channel/scene-media";
import { validateComposition } from "../../src/shared/compose";
import { BASELINE_MEDIA, SCENE_BASELINE } from "../fixtures/scene-baseline";

const mediaKinds = new Map([...BASELINE_MEDIA].map(([id, row]) => [id, row.kind]));

describe("scene baseline", () => {
  it.each(SCENE_BASELINE)("keeps scene, deadline and trim record of documents without the new fields: $name",
    ({ input, media, expected }) => {
      expect(validateComposition(input.storedDoc, mediaKinds).errors).toEqual([]);
      // Compared as JSON text, so an additional field with `null` shows up too.
      expect(JSON.stringify(composeAlertScene(input, media))).toBe(expected);
    });
});
