import { describe, expect, it } from "vitest";
import { ApiError, displayError } from "../../src/dashboard/data/api";
import { alertInScene, MAIN_SCENE, sceneOfTopfi, scenesOfAlert, sceneToShow, widgetInScene, neighbourOf } from "../../src/dashboard/scenes/scene-places";
import { alertNowhereText, sceneErrorText, sceneNamesText } from "../../src/dashboard/scenes/scene-texts";

const doc = (frame?: object) => ({ layers: [], ...(frame ? { frame } : {}) }) as never;
const frame = { w: 800, h: 200, x: 10, y: 20, sw: 30 };

describe("alerts in a scene", () => {
  const places = [
    { overlay: "main", on: true, place: { x: 10, y: 20, sw: 30 } },
    { overlay: "irl", on: true, place: null },
    { overlay: "off", on: false, place: { x: 1, y: 2, sw: 3 } }
  ];

  it("takes the entry, its place or the one of the frame", () => {
    expect(alertInScene({ doc: doc(frame), places }, "off")).toEqual({ isPlaced: true, on: false, place: { x: 1, y: 2, sw: 3 } });
    expect(alertInScene({ doc: doc(frame), places }, "irl")).toEqual({ isPlaced: true, on: true, place: { x: 10, y: 20, sw: 30 } });
  });

  it("is not there without an entry; its place would be where the frame says, else top left in full width", () => {
    expect(alertInScene({ doc: doc(frame), places }, "other")).toEqual({ isPlaced: false, on: false, place: { x: 10, y: 20, sw: 30 } });
    expect(alertInScene({ doc: doc(), places }, "other")).toEqual({ isPlaced: false, on: false, place: { x: 0, y: 0, sw: 100 } });
  });

  it("is there and on in the first scene only when the places are missing", () => {
    expect(alertInScene({ doc: doc() }, MAIN_SCENE)).toMatchObject({ isPlaced: true, on: true });
    expect(alertInScene({ doc: doc() }, "irl")).toMatchObject({ isPlaced: false, on: false });
    expect(scenesOfAlert({ doc: doc() })).toEqual(["main"]);
  });

  it("names the scenes where it is on", () => {
    expect(scenesOfAlert({ doc: doc(), places })).toEqual(["main", "irl"]);
  });

  it("warns when it plays nowhere, and tells lying nowhere from being off everywhere", () => {
    expect(alertNowhereText({ places })).toBeNull();
    expect(alertNowhereText({})).toBeNull();
    expect(alertNowhereText({ places: [places[2]!] })).toBe("In keiner Szene eingeschaltet, ist nirgends zu sehen");
    expect(alertNowhereText({ places: [] })).toBe("Liegt in keiner Szene, ist nirgends zu sehen");
  });

  it("leads to the first scene it lies in, else to the first one", () => {
    expect(sceneToShow({ places: [places[2]!] })).toBe("off");
    expect(sceneToShow({ places: [] })).toBe(MAIN_SCENE);
    expect(sceneToShow({})).toBe(MAIN_SCENE);
  });
});

describe("widgets in a scene", () => {
  const widget = { places: [{ overlay: "irl", place: { x: 1, y: 2, sw: 3 } }], shown_in: ["irl"] };

  it("has a place and a state only where it lies", () => {
    expect(widgetInScene(widget, "irl")).toEqual({ place: { x: 1, y: 2, sw: 3 }, shown: true });
    expect(widgetInScene(widget, "main")).toEqual({ place: null, shown: false });
  });
});

describe("texts", () => {
  it("names scenes, and a deleted one as such", () => {
    const scenes = [{ key: "a", name: "Gaming" }, { key: "b", name: "IRL" }];
    expect(sceneNamesText(["a", "b"], scenes)).toBe("in Gaming, IRL");
    expect(sceneNamesText(["a", "gone"], scenes)).toBe("in Gaming, gelöschte Szene");
    expect(sceneNamesText([], scenes)).toBe("");
  });

  it.each([
    ["overlay_limit", "Ein Kanal kann höchstens 20 Szenen haben. Nichts wurde geändert."],
    ["overlay_not_found", "Diese Szene gibt es nicht mehr."],
    ["overlay_required", "Die erste Szene lässt sich nicht löschen."],
    ["topfi_inside", "Topfi liegt in dieser Szene. Lege Topfi zuerst in eine andere."],
    ["topfi_busy", "Topfi spricht gerade. Versuch es gleich noch einmal."],
    ["widget_not_placed", "Das Widget liegt nicht in dieser Szene."],
    ["widget_place_limit", "Ein Widget kann höchstens in 20 Szenen liegen."],
    ["link_signing_unavailable", "Der Server kann gerade keine Adressen ausstellen."],
    ["channel_not_active", "Der Kanal ist nicht aktiv: noch nicht autorisiert oder gesperrt."],
    ["document_too_large", "Dieser Alert ist zu groß, um ihn zu verschieben. Entferne im Editor Ebenen."]
  ])("has a text for %s", (code, text) => {
    expect(sceneErrorText(new ApiError(409, code))).toBe(text);
  });

  const invalid = (field: string, code: string) =>
    new ApiError(400, "validation_failed", { fields: [{ field, code }] });

  it.each([
    ["alerts[2].doc", "document_too_large", "Dieser Alert ist zu groß, um ihn zu verschieben. Entferne im Editor Ebenen."],
    ["name", "text", "Gib einen Namen mit 1 bis 40 Zeichen ein."],
    ["name", "duplicate", "Eine andere Szene heißt schon so."],
    ["w", "range", "Breite und Höhe müssen zwischen 200 und 4096 Pixeln liegen."],
    ["h", "range", "Breite und Höhe müssen zwischen 200 und 4096 Pixeln liegen."]
  ])("has a text for the field %s with %s", (field, code, text) => {
    expect(sceneErrorText(invalid(field, code))).toBe(text);
  });

  it("leaves everything else to the general texts", () => {
    for (const error of [new ApiError(409, "change_history_full"), invalid("x", "range"), new Error("x")]) {
      expect(sceneErrorText(error)).toBe(displayError(error));
    }
  });
});

describe("the scene of Topfi", () => {
  it("is the one that says so, the first one while the list is missing", () => {
    expect(sceneOfTopfi([{ key: "main", topfi: false }, { key: "irl", topfi: true }])).toBe("irl");
    expect(sceneOfTopfi([])).toBe(MAIN_SCENE);
    expect(sceneOfTopfi(undefined)).toBe(MAIN_SCENE);
  });
});

describe("neighbourOf", () => {
  it.each([
    ["der nächste danach", ["a", "b", "c"], "b", ["a", "c"], "c"],
    ["sonst der davor", ["a", "b", "c"], "c", ["a", "b"], "b"],
    ["auch über Weggefallene hinweg", ["a", "b", "c", "d"], "b", ["a", "d"], "d"],
    ["nichts, wenn keiner bleibt", ["a"], "a", [], null],
    ["nichts, wenn er nie da war", ["a"], "x", ["a"], null]
  ])("%s", (_, before, gone, now, wanted) => { expect(neighbourOf<string>(before, gone, now)).toBe(wanted); });
});
