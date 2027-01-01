import { describe, expect, it } from "vitest";
import {
  applyDraft, dropRemoved, emptyDraft, holdElement, isEmptyDraft, placeAlert, placeElement, placeTopfi, placeWidget, pruneDraft, reconcileDraft, requestBody,
  resizeScene, rowChange, setAlertOn, setAlertPlaced, setWidgetPlaced, setWidgetShown, takenOutAlerts, type SceneData, type SceneDraft
} from "../../src/dashboard/scenes/scene-draft";
import type { OverlayInfo } from "../../src/shared/overlays";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";

const frame = { w: 800, h: 200, x: 10, y: 20, sw: 30 };

const alert = (id: number, record: string, over: Record<string, unknown> = {}) => ({
  id, record_id: record, name: `Alert ${record}`, revision: 1, doc: { layers: [], frame } as never,
  places: [{ overlay: "main", on: true, place: null }, { overlay: "irl", on: false, place: null }], ...over
});
const widget = (id: number, record: string, over: Partial<WidgetView> = {}): WidgetView => ({
  id, record_id: record, name: `Widget ${record}`, kind: "hot_words", revision: 1, settings: {},
  place: { x: 1, y: 2, sw: 20 }, places: [{ overlay: "main", place: { x: 1, y: 2, sw: 20 } }], shown_in: [],
  live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null, ...over
} as unknown as WidgetView);
const scene = (key: string, topfi = false): OverlayInfo => ({
  key, record_id: key === "main" ? null : key, revision: key === "main" ? null : 1, name: key, w: 1920, h: 1080,
  url: null, alerts: 0, widgets: 0, connected: 0, topfi
});
const data = (over: Partial<SceneData> = {}): SceneData => ({
  alerts: [alert(1, "a"), alert(2, "b")],
  widgets: [widget(7, "w"), widget(8, "v", { shown_in: ["main"] })],
  scenes: [scene("main", true), scene("irl")],
  mainSize: { w: 1920, h: 1080 },
  topfi: { x: 1245 / 1920 * 100, y: 308 / 1080 * 100, sw: 510 / 1920 * 100 },
  ...over
});

const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};

const main = () => emptyDraft("main");

describe("only what was touched", () => {
  it("moves without switching and switches without a place", () => {
    const saved = freeze(data());
    let draft = placeAlert(freeze(main()), saved, "a", { x: 40, y: 20, sw: 30 });
    draft = placeWidget(freeze(draft), saved, "v", { y: 9 });
    expect(requestBody(draft, saved)).toEqual({
      alerts: [{ id: 1, record_id: "a", x: { from: 10, to: 40 } }],
      widgets: [{ id: 8, record_id: "v", y: { from: 2, to: 9 } }]
    });
    let eyes = setAlertOn(main(), saved, "a", false);
    eyes = setWidgetShown(eyes, saved, "w", true);
    expect(requestBody(eyes, saved)).toEqual({
      alerts: [{ id: 1, record_id: "a", on: false }],
      widgets: [{ id: 7, record_id: "w", shown: true }]
    });
  });

  it("keeps the first from", () => {
    const saved = data();
    const first = placeAlert(main(), saved, "a", { x: 40 });
    const moved = data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 50 } } })] });
    expect(placeAlert(first, moved, "a", { x: 60 }).alerts.a!.x).toEqual({ from: 10, to: 60 });
  });

  it("ignores elements and widgets it cannot change", () => {
    const saved = data();
    const draft = main();
    expect(setAlertOn(draft, saved, "gone", true)).toBe(draft);
    expect(placeWidget(emptyDraft("irl"), saved, "w", { x: 5 }).widgets).toEqual({});
    expect(setWidgetShown(emptyDraft("irl"), saved, "w", true).widgets).toEqual({});
    expect(placeTopfi(emptyDraft("irl"), saved, { x: 5 }).topfi).toBeUndefined();
  });

  it("is empty only without anything", () => {
    expect(isEmptyDraft(main())).toBe(true);
    expect(requestBody(main(), data())).toBeNull();
    expect(isEmptyDraft(setAlertOn(main(), data(), "a", false))).toBe(false);
  });
});

describe("back to the start", () => {
  const saved = data();

  it.each<[string, (draft: SceneDraft) => SceneDraft, (draft: SceneDraft) => SceneDraft]>([
    ["alert eye", (d) => setAlertOn(d, saved, "a", false), (d) => setAlertOn(d, saved, "a", true)],
    ["alert place", (d) => placeAlert(d, saved, "a", { x: 40 }), (d) => placeAlert(d, saved, "a", { x: 10 })],
    ["alert taken out", (d) => setAlertPlaced(d, saved, "a", false), (d) => setAlertPlaced(d, saved, "a", true)],
    ["widget eye", (d) => setWidgetShown(d, saved, "w", true), (d) => setWidgetShown(d, saved, "w", false)],
    ["widget place", (d) => placeWidget(d, saved, "w", { sw: 33 }), (d) => placeWidget(d, saved, "w", { sw: 20 })],
    ["widget taken out", (d) => setWidgetPlaced(d, saved, "w", false), (d) => setWidgetPlaced(d, saved, "w", true)],
    ["topfi", (d) => placeTopfi(d, saved, { x: 10 }), (d) => placeTopfi(d, saved, { x: saved.topfi!.x })],
    ["size", (d) => resizeScene(d, saved, { w: 1080, h: 1920 }), (d) => resizeScene(d, saved, { w: 1920, h: 1080 })]
  ])("empties the draft: %s", (_name, change, back) => {
    const changed = change(main());
    expect(isEmptyDraft(changed)).toBe(false);
    expect(isEmptyDraft(back(changed))).toBe(true);
  });

  it("forgets the noise of steps there and back, and of the two shown decimals", () => {
    const rough = data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 1.005 } } })] });
    let draft = placeAlert(main(), rough, "a", { x: 1.005 + 0.5 });
    draft = placeAlert(draft, rough, "a", { x: 1.005 + 0.5 - 0.5 });
    expect(isEmptyDraft(draft)).toBe(true);
    // Topfi liegt bei 64.84375; das Zahlenfeld zeigt 64.84.
    expect(isEmptyDraft(placeTopfi(placeTopfi(main(), saved, { x: 10 }), saved, { x: 64.84 }))).toBe(true);
  });

  it("drops what the stored state has reached", () => {
    let draft = setWidgetShown(main(), saved, "w", true);
    draft = setAlertOn(draft, saved, "a", false);
    draft = placeAlert(draft, saved, "b", { x: 40 });
    draft = resizeScene(draft, saved, { w: 1080, h: 1080 });
    const reached = data({
      widgets: [widget(7, "w", { shown_in: ["main"] })],
      alerts: [alert(1, "a", { places: [{ overlay: "main", on: false, place: null }] }),
        alert(2, "b", { doc: { layers: [], frame: { ...frame, x: 40 } } })],
      mainSize: { w: 1080, h: 1080 }
    });
    expect(isEmptyDraft(pruneDraft(draft, reached))).toBe(true);
    expect(requestBody(draft, reached)).toBeNull();
  });

  it("stays the same object when nothing is dropped, and waits for what is not loaded", () => {
    const draft = setAlertOn(main(), saved, "a", false);
    expect(pruneDraft(draft, saved)).toBe(draft);
    expect(pruneDraft(draft, data({ alerts: undefined }))).toBe(draft);
    const both = resizeScene(placeTopfi(draft, saved, { x: 10 }), saved, { w: 1080, h: 1080 });
    expect(pruneDraft(both, saved)).toBe(both);
  });
});

describe("adding and taking out a widget", () => {
  const saved = data();
  const irl = () => emptyDraft("irl");

  it("adds, places, shows and takes out again to an empty draft", () => {
    let draft = setWidgetPlaced(irl(), saved, "w", true);
    expect(requestBody(draft, saved)).toEqual({ widgets: [{ id: 7, record_id: "w", placed: true }] });
    draft = placeWidget(draft, saved, "w", { x: 50 });
    draft = setWidgetShown(draft, saved, "w", true);
    expect(requestBody(draft, saved)).toEqual({ widgets: [{ id: 7, record_id: "w", placed: true, shown: true,
      x: { from: DEFAULT_WIDGET_PLACE.x, to: 50 } }] });
    expect(isEmptyDraft(setWidgetPlaced(draft, saved, "w", false))).toBe(true);
  });

  it("starts at the default place and shows there", () => {
    const draft = setWidgetPlaced(irl(), saved, "w", true);
    const shown = applyDraft(draft, saved).widgets!.find((item) => item.record_id === "w")!;
    expect(shown.places).toContainEqual({ overlay: "irl", place: DEFAULT_WIDGET_PLACE });
    expect(shown.shown_in).toEqual([]);
  });

  it("sends only placed for a shown widget taken out", () => {
    const moved = placeWidget(main(), saved, "v", { x: 30 });
    const draft = setWidgetPlaced(moved, saved, "v", false);
    expect(requestBody(draft, saved)).toEqual({ widgets: [{ id: 8, record_id: "v", placed: false }] });
    const shown = applyDraft(draft, saved).widgets!.find((item) => item.record_id === "v")!;
    expect(shown.places).toEqual([]);
    expect(shown.shown_in).toEqual([]);
    expect(shown.place).toEqual(DEFAULT_WIDGET_PLACE);
    expect(placeWidget(draft, saved, "v", { x: 40 })).toBe(draft);
    expect(setWidgetShown(draft, saved, "v", false)).toBe(draft);
  });
});

describe("adding and taking out an alert", () => {
  const onlyMain = [{ overlay: "main", on: true, place: null }];
  const saved = freeze(data({ alerts: [alert(1, "a", { places: onlyMain }), alert(2, "b", { places: [] })] }));
  const irl = () => emptyDraft("irl");
  const shown = (draft: SceneDraft, stand: SceneData = saved) => applyDraft(freeze(draft), stand).alerts!;

  it("adds it switched on at its frame, sends placed with the switch, and takes it out again to an empty draft", () => {
    let draft = setAlertPlaced(irl(), saved, "a", true);
    expect(requestBody(draft, saved)).toEqual({ alerts: [{ id: 1, record_id: "a", placed: true, on: true }] });
    expect(shown(draft)[0]!.places).toEqual([...onlyMain, { overlay: "irl", on: true, place: null }]);
    draft = placeAlert(draft, saved, "a", { x: 40 });
    draft = setAlertOn(draft, saved, "a", false);
    expect(requestBody(draft, saved)).toEqual({ alerts: [{ id: 1, record_id: "a", placed: true, on: false, x: { from: 10, to: 40 } }] });
    expect(shown(draft)[0]!.places![1]).toEqual({ overlay: "irl", on: false, place: { x: 40, y: 20, sw: 30 } });
    expect(requestBody(setAlertOn(draft, saved, "a", true), saved)!.alerts![0]).toHaveProperty("on", true);
    expect(isEmptyDraft(setAlertPlaced(draft, saved, "a", false))).toBe(true);
  });

  it("sends only placed for one taken out, whatever was changed before", () => {
    const changed = setAlertOn(placeAlert(main(), saved, "a", { x: 40 }), saved, "a", false);
    const draft = setAlertPlaced(changed, saved, "a", false);
    expect(requestBody(draft, saved)).toEqual({ alerts: [{ id: 1, record_id: "a", placed: false }] });
    expect(shown(draft)[0]!.places).toEqual([]);
    expect(placeAlert(draft, saved, "a", { x: 50 })).toBe(draft);
    expect(setAlertOn(draft, saved, "a", true)).toBe(draft);
    expect(setAlertPlaced(draft, saved, "a", false)).toBe(draft);
  });

  it("changes nothing about one that is not in the scene", () => {
    const draft = irl();
    expect(setAlertOn(draft, saved, "a", true)).toBe(draft);
    expect(placeAlert(draft, saved, "a", { x: 40 })).toBe(draft);
    expect(setAlertPlaced(draft, saved, "a", false)).toBe(draft);
    expect(setAlertPlaced(draft, saved, "gone", true)).toBe(draft);
  });

  it("puts the first scene first, also for one that was nowhere or came without places", () => {
    const further = data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on: false, place: null }] }), alert(2, "b", { places: undefined })] });
    expect(shown(setAlertPlaced(main(), further, "a", true), further)[0]!.places!.map(({ overlay }) => overlay)).toEqual(["main", "irl"]);
    expect(shown(setAlertPlaced(main(), saved, "b", true))[1]!.places).toEqual(onlyMain);
    expect(shown(setAlertPlaced(main(), further, "b", false), further)[1]!.places).toEqual([]);
  });

  it("survives a new stored state and is done once that has reached it", () => {
    const added = placeAlert(setAlertPlaced(irl(), saved, "a", true), saved, "a", { x: 40 });
    const out = setAlertPlaced(main(), saved, "a", false);
    const renamed = data({ alerts: [alert(1, "a", { places: onlyMain, revision: 9 })] });
    for (const draft of [added, out]) {
      expect(pruneDraft(draft, renamed)).toBe(draft);
      expect(reconcileDraft(draft, renamed)).toEqual({ draft, removed: [], changed: [], takenOut: [] });
    }
    const there = data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on: true, place: { x: 40, y: 20, sw: 30 } }] })] });
    expect(isEmptyDraft(pruneDraft(added, there))).toBe(true);
    expect(isEmptyDraft(pruneDraft(out, there))).toBe(true);
  });

  it("compares the place of one that someone else added meanwhile", () => {
    const draft = placeAlert(setAlertPlaced(irl(), saved, "a", true), saved, "a", { x: 50 });
    const there = data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on: true, place: { x: 8, y: 5, sw: 29 } }] })] });
    const result = reconcileDraft(draft, there);
    expect(result.changed).toEqual([{ kind: "alert", record_id: "a", name: "Alert a" }]);
    expect(requestBody(result.draft, there)).toEqual({ alerts: [{ id: 1, record_id: "a", x: { from: 8, to: 50 } }] });
  });
});

describe("an added alert that is discarded in the middle of a gesture", () => {
  const saved = freeze(data({ alerts: [alert(1, "a", { places: [{ overlay: "main", on: true, place: null }] })] }));

  it("is not taken for one that someone else took out", () => {
    const added = setAlertPlaced(emptyDraft("irl"), saved, "a", true);
    const held = holdElement("irl", saved, { kind: "alert", record_id: "a" })!;
    for (const discarded of [setAlertPlaced(added, saved, "a", false), emptyDraft("irl")]) {
      expect(placeElement(discarded, saved, held, { x: 40 })).toBe(discarded);
    }
    expect(placeElement(added, saved, held, { x: 40 }).alerts.a!.x).toEqual({ from: 10, to: 40 });
  });
});

describe("an added alert that someone else added switched off meanwhile", () => {
  const saved = freeze(data({ alerts: [alert(1, "a", { places: [] })] }));
  const added = freeze(setAlertPlaced(emptyDraft("irl"), saved, "a", true));
  const there = (on: boolean) => freeze(data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on, place: null }] })] }));

  it("keeps the switch it shows until that is saved", () => {
    for (const draft of [pruneDraft(added, there(false)), reconcileDraft(added, there(false)).draft]) {
      expect(requestBody(draft, there(false))).toEqual({ alerts: [{ id: 1, record_id: "a", on: true }] });
      expect(rowChange(draft, there(false), { kind: "alert", record_id: "a" })).toBe("switched_on");
      expect(applyDraft(draft, there(false)).alerts![0]!.places![0]!.on).toBe(true);
    }
    expect(requestBody(added, there(false))).toEqual({ alerts: [{ id: 1, record_id: "a", on: true }] });
    expect(isEmptyDraft(pruneDraft(added, there(true)))).toBe(true);
  });
});

describe("an alert that someone else took out while it was changed here", () => {
  const saved = freeze(data());
  const changed = freeze(setAlertOn(placeAlert(emptyDraft("irl"), saved, "a", { x: 40 }), saved, "a", true));
  const gone = freeze(data({ alerts: [alert(1, "a", { places: [{ overlay: "main", on: true, place: null }] })] }));

  it("keeps the changes, names it and never adds it by itself", () => {
    expect(pruneDraft(changed, gone)).toBe(changed);
    expect(dropRemoved(changed, gone)).toEqual({ draft: changed, removed: [] });
    expect(reconcileDraft(changed, gone)).toEqual({ draft: changed, removed: [], changed: [], takenOut: ["Alert a"] });
    expect(takenOutAlerts(changed, gone)).toEqual(["Alert a"]);
    expect(takenOutAlerts(changed, saved)).toEqual([]);
    expect(rowChange(changed, gone, { kind: "alert", record_id: "a" })).toBe("taken_out_elsewhere");
    expect(applyDraft(changed, gone).alerts![0]!.places).toEqual([{ overlay: "main", on: true, place: null }]);
    expect(requestBody(changed, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", on: true, x: { from: 10, to: 40 } }] });
    // Weiter ändern lässt er sich so nicht.
    expect(placeAlert(changed, gone, "a", { x: 50 })).toBe(changed);
  });

  it("keeps what a gesture was changing when it was taken out", () => {
    const held = holdElement("irl", saved, { kind: "alert", record_id: "a" })!;
    const draft = placeElement(emptyDraft("irl"), gone, held, { x: 40 });
    expect(takenOutAlerts(draft, gone)).toEqual(["Alert a"]);
    expect(requestBody(draft, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", x: { from: 10, to: 40 } }] });
  });

  it("comes back with its changes only when it is added, and is forgotten when it is taken out", () => {
    const added = setAlertPlaced(changed, gone, "a", true);
    expect(requestBody(added, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", placed: true, on: true, x: { from: 10, to: 40 } }] });
    expect(isEmptyDraft(setAlertPlaced(changed, gone, "a", false))).toBe(true);
  });

  it("is an ordinary change again when someone puts it back", () => {
    expect(pruneDraft(changed, saved)).toBe(changed);
    expect(rowChange(changed, saved, { kind: "alert", record_id: "a" })).toBe("switched_on");
  });
});

describe("only touched fields against a foreign change", () => {
  it("shows both and sends only x", () => {
    const saved = data();
    const draft = placeWidget(main(), saved, "w", { x: 30 });
    const moved = data({ widgets: [widget(7, "w", { places: [{ overlay: "main", place: { x: 1, y: 2, sw: 44 } }] })] });
    expect(applyDraft(draft, moved).widgets![0]!.places).toEqual([{ overlay: "main", place: { x: 30, y: 2, sw: 44 } }]);
    expect(requestBody(draft, moved)).toEqual({ widgets: [{ id: 7, record_id: "w", x: { from: 1, to: 30 } }] });
  });

  it("leaves topfi as drafted until a save was refused", () => {
    const saved = data();
    const draft = placeTopfi(main(), saved, { y: 50 });
    expect(draft.topfi!.y!.to).toBe(540 / 1080 * 100);
    const grown = data({ topfi: { ...saved.topfi!, sw: 960 / 1920 * 100 } });
    expect(pruneDraft(draft, grown)).toBe(draft);
    expect(applyDraft(draft, grown).topfi).toEqual({ x: saved.topfi!.x, y: 50, sw: 50 });
    expect(requestBody(draft, grown)).toEqual({ topfi: { y: { from: saved.topfi!.y, to: 50 } } });
    const { draft: fitted, changed } = reconcileDraft(draft, grown);
    expect(fitted.topfi).toEqual({ y: { from: saved.topfi!.y, to: 120 / 1080 * 100 } });
    expect(changed).toEqual([{ kind: "topfi", name: "Topfi" }]);
  });

  it("never adds an untouched topfi field by itself, only after a refused save", () => {
    const saved = data({ topfi: { x: 60, y: 20, sw: 20 } });
    const draft = placeTopfi(main(), saved, { sw: 40 });
    expect(Object.keys(draft.topfi!)).toEqual(["sw"]);
    const lowered = data({ topfi: { x: 60, y: 50, sw: 20 } });
    expect(pruneDraft(draft, lowered)).toBe(draft);
    expect(requestBody(draft, lowered)).toEqual({ topfi: { sw: { from: 20, to: 40 } } });
    const { draft: fitted, changed } = reconcileDraft(draft, lowered);
    expect(fitted.topfi).toEqual({ sw: { from: 20, to: 40 }, y: { from: 50, to: 312 / 1080 * 100 } });
    expect(changed).toEqual([{ kind: "topfi", name: "Topfi" }]);
    expect(reconcileDraft(fitted, lowered)).toEqual({ draft: fitted, removed: [], changed: [], takenOut: [] });
  });

  it("records an untouched topfi field that the own one pushes", () => {
    const saved = data();
    const draft = placeTopfi(main(), saved, { sw: 100 });
    expect(Object.keys(draft.topfi!).sort()).toEqual(["sw", "y"]);
    expect(draft.topfi!.y).toEqual({ from: saved.topfi!.y, to: -840 / 1080 * 100 });
  });
});

describe("a gesture that began before a foreign change", () => {
  const saved = data();
  const held = holdElement("main", saved, { kind: "widget", record_id: "w" })!;
  const start = held.start;

  it("compares with the place it began from, and keeps the from of an earlier one", () => {
    const moved = data({ widgets: [widget(7, "w", { places: [{ overlay: "main", place: { x: 1, y: 2, sw: 44 } }] })] });
    const draft = placeElement(main(), moved, held, { x: 30 });
    expect(requestBody(draft, moved)).toEqual({ widgets: [{ id: 7, record_id: "w", x: { from: start.x, to: 30 } }] });
    const later = holdElement("main", moved, { kind: "widget", record_id: "w" })!;
    expect(placeElement(draft, moved, later, { x: 35 }).widgets.w!.x).toEqual({ from: start.x, to: 35 });
  });

  it("changes nothing in another scene or for a record that is gone", () => {
    const other = emptyDraft("irl");
    expect(placeElement(other, saved, held, { x: 30 })).toBe(other);
    const draft = main();
    expect(placeElement(draft, data({ widgets: [widget(7, "neu")] }), held, { x: 30 })).toBe(draft);
    expect(holdElement("main", data({ topfi: undefined }), { kind: "topfi" })).toBeNull();
  });
});

describe("laying the draft over the data", () => {
  it("delivers the same types and leaves the inputs alone", () => {
    const saved = freeze(data());
    let draft = setAlertOn(emptyDraft("irl"), saved, "a", true);
    draft = placeAlert(draft, saved, "b", { x: 40 });
    draft = resizeScene(draft, saved, { w: 1080, h: 1920 });
    const shown = applyDraft(freeze(draft), saved);
    expect(shown.alerts![0]!.places![1]).toEqual({ overlay: "irl", on: true, place: null });
    expect(shown.alerts![1]!.places![1]).toEqual({ overlay: "irl", on: false, place: { x: 40, y: 20, sw: 30 } });
    expect(shown.scenes![1]).toMatchObject({ w: 1080, h: 1920 });
    expect(shown.mainSize).toEqual({ w: 1920, h: 1080 });
    expect(shown.topfi).toEqual(saved.topfi);
  });

  it("resizes the first scene and keeps an alert without places on in it", () => {
    const saved = data({ alerts: [alert(1, "a", { places: undefined })] });
    const shown = applyDraft(resizeScene(setAlertPlaced(emptyDraft("irl"), saved, "a", true), saved, { w: 1600, h: 400 }), saved);
    expect(shown.alerts![0]!.places).toEqual([{ overlay: "main", on: true, place: null }, { overlay: "irl", on: true, place: null }]);
    const first = applyDraft(resizeScene(main(), saved, { w: 1600, h: 400 }), saved);
    expect(first.mainSize).toEqual({ w: 1600, h: 400 });
    expect(first.scenes![0]).toMatchObject({ w: 1600, h: 400 });
  });

  it("puts the first scene first among the places of a widget", () => {
    const saved = data({ widgets: [widget(7, "w", { places: [{ overlay: "irl", place: { x: 1, y: 1, sw: 9 } }] })] });
    const shown = applyDraft(setWidgetPlaced(main(), saved, "w", true), saved).widgets![0]!;
    expect(shown.places.map(({ overlay }) => overlay)).toEqual(["main", "irl"]);
    expect(shown.place).toEqual(DEFAULT_WIDGET_PLACE);
  });
});

describe("reconciling", () => {
  const saved = data();
  const full = () => {
    let draft = placeAlert(main(), saved, "a", { x: 40, y: 50 });
    draft = setAlertOn(draft, saved, "b", false);
    draft = placeWidget(draft, saved, "w", { x: 30 });
    draft = setWidgetShown(draft, saved, "v", false);
    draft = placeTopfi(draft, saved, { x: 10 });
    return resizeScene(draft, saved, { w: 1080, h: 1080 });
  };

  it("removes, drops and refreshes across several elements", () => {
    const fresh = data({
      alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 11, y: 50 } } })],
      widgets: [widget(7, "w", { places: [] }), widget(8, "v", { shown_in: ["main"] })],
      scenes: [scene("main"), scene("irl", true)],
      mainSize: { w: 1600, h: 400 }
    });
    const result = reconcileDraft(freeze(full()), freeze(fresh));
    expect(result.removed).toEqual([
      { kind: "alert", record_id: "b", name: "Alert b", reason: "gone" },
      { kind: "widget", record_id: "w", name: "Widget w", reason: "not_here" },
      { kind: "topfi", name: "Topfi", reason: "not_here" }
    ]);
    expect(result.changed).toEqual([
      { kind: "size" },
      { kind: "alert", record_id: "a", name: "Alert a" }
    ]);
    expect(requestBody(result.draft, fresh)).toEqual({
      size: { from: { w: 1600, h: 400 }, to: { w: 1080, h: 1080 } },
      alerts: [{ id: 1, record_id: "a", x: { from: 11, to: 40 } }],
      widgets: [{ id: 8, record_id: "v", shown: false }]
    });
  });

  it("names nothing when all is reached or untouched", () => {
    const same = reconcileDraft(full(), saved);
    expect(same).toMatchObject({ removed: [], changed: [] });
    expect(same.draft).toEqual(full());
    const out = setWidgetPlaced(main(), saved, "w", false);
    const taken = reconcileDraft(out, data({ widgets: [widget(7, "w", { places: [] })] }));
    expect(taken).toMatchObject({ removed: [], changed: [] });
    expect(isEmptyDraft(taken.draft)).toBe(true);
  });

  it("drops an alert replaced under the same id and place, and keeps the rest", () => {
    const fresh = data({ alerts: [alert(1, "other"), alert(2, "b")] });
    const result = reconcileDraft(full(), fresh);
    expect(result.removed).toEqual([{ kind: "alert", record_id: "a", name: "Alert a", reason: "gone" }]);
    expect(Object.keys(result.draft.alerts)).toEqual(["b"]);
    expect(Object.keys(result.draft.widgets)).toEqual(["w", "v"]);
  });

  it("follows a record to its new number", () => {
    const saved = data();
    const draft = setWidgetShown(setAlertOn(main(), saved, "a", false), saved, "w", true);
    const restored = freeze(data({ alerts: [alert(11, "a"), alert(1, "other")], widgets: [widget(17, "w")] }));
    const left = reconcileDraft(freeze(draft), restored);
    expect(left).toMatchObject({ removed: [], changed: [], draft: { alerts: { a: { id: 11 } }, widgets: { w: { id: 17 } } } });
    expect(requestBody(draft, restored)).toEqual({ alerts: [{ id: 11, record_id: "a", on: false }],
      widgets: [{ id: 17, record_id: "w", shown: true }] });
  });

  it("keeps a widget the draft adds", () => {
    let draft = setWidgetPlaced(emptyDraft("irl"), saved, "w", true);
    draft = placeWidget(draft, saved, "w", { x: 50 });
    const result = reconcileDraft(draft, saved);
    expect(result).toMatchObject({ removed: [], changed: [] });
    expect(result.draft).toEqual(draft);
  });

  it("refreshes the place of an added widget that someone else added meanwhile", () => {
    const draft = placeWidget(setWidgetPlaced(emptyDraft("irl"), saved, "w", true), saved, "w", { x: 50 });
    const there = data({ widgets: [widget(7, "w", { places: [{ overlay: "irl", place: { x: 8, y: 5, sw: 29 } }] })] });
    const result = reconcileDraft(draft, there);
    expect(result.changed).toEqual([{ kind: "widget", record_id: "w", name: "Widget w" }]);
    expect(requestBody(result.draft, there)).toEqual({ widgets: [{ id: 7, record_id: "w", x: { from: 8, to: 50 } }] });
  });

  it("takes the frame for an alert without an own place in a further scene", () => {
    const draft = placeAlert(emptyDraft("irl"), saved, "a", { x: 40 });
    expect(draft.alerts.a!.x).toEqual({ from: 10, to: 40 });
    const fresh = data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 12 } } })] });
    const result = reconcileDraft(draft, fresh);
    expect(result.draft.alerts.a!.x).toEqual({ from: 12, to: 40 });
  });

  it("leaves what is not loaded", () => {
    const draft = full();
    const result = reconcileDraft(draft, { mainSize: saved.mainSize });
    expect(result).toMatchObject({ draft, removed: [], changed: [] });
  });
});

describe("dropping what is gone", () => {
  const draftOf = (saved: SceneData): SceneDraft => {
    let draft = setAlertOn(placeAlert(main(), saved, "a", { x: 40 }), saved, "b", false);
    draft = placeWidget(setWidgetShown(draft, saved, "w", true), saved, "v", { y: 9 });
    return placeTopfi(draft, saved, { x: 10 });
  };

  it("names what is deleted or lies elsewhere and keeps the rest with its first from", () => {
    const draft = freeze(draftOf(data()));
    const saved = freeze(data({
      alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 25 } } })],
      widgets: [widget(7, "w"), widget(8, "v", { places: [] })],
      scenes: [scene("main"), scene("irl", true)]
    }));
    const { draft: left, removed } = dropRemoved(draft, saved);
    expect(removed.map(({ kind, name }) => [kind, name])).toEqual([["alert", "Alert b"], ["widget", "Widget v"], ["topfi", "Topfi"]]);
    expect(left).toEqual({ scene: "main", alerts: { a: draft.alerts.a }, widgets: { w: draft.widgets.w } });
    expect(left.alerts.a?.x?.from).toBe(10);
  });

  it("stays the same object when nothing is gone or loaded", () => {
    const draft = draftOf(data());
    expect(dropRemoved(draft, data()).draft).toBe(draft);
    expect(dropRemoved(draft, {} as SceneData).draft).toBe(draft);
  });
});

describe("state of a row", () => {
  const saved = data();
  const irl = () => emptyDraft("irl");

  it("tells what saving changes", () => {
    const at = (draft: SceneDraft, kind: "alert" | "widget", record: string) => rowChange(draft, saved, { kind, record_id: record });
    expect(at(main(), "alert", "a")).toBeNull();
    expect(at(setAlertOn(irl(), saved, "a", true), "alert", "a")).toBe("switched_on");
    expect(at(setAlertOn(main(), saved, "a", false), "alert", "a")).toBe("switched_off");
    expect(at(placeAlert(main(), saved, "a", { x: 40 }), "alert", "a")).toBe("moved_on");
    expect(at(placeAlert(irl(), saved, "a", { x: 40 }), "alert", "a")).toBe("moved_off");
    expect(at(setWidgetShown(main(), saved, "w", true), "widget", "w")).toBe("shown");
    expect(at(setWidgetShown(main(), saved, "v", false), "widget", "v")).toBe("hidden");
    expect(at(placeWidget(main(), saved, "v", { x: 40 }), "widget", "v")).toBe("moved_shown");
    expect(at(placeWidget(main(), saved, "w", { x: 40 }), "widget", "w")).toBe("moved_hidden");
    const away = data({ alerts: [alert(1, "a", { places: [] })] });
    const joined = setAlertPlaced(main(), away, "a", true);
    expect(rowChange(joined, away, { kind: "alert", record_id: "a" })).toBe("added");
    expect(rowChange(setAlertOn(joined, away, "a", false), away, { kind: "alert", record_id: "a" })).toBe("added_off");
    expect(at(setAlertPlaced(main(), saved, "a", false), "alert", "a")).toBe("taken_out");
    const added = setWidgetPlaced(irl(), saved, "w", true);
    expect(at(added, "widget", "w")).toBe("added");
    expect(at(setWidgetShown(added, saved, "w", true), "widget", "w")).toBe("added_shown");
    expect(at(setWidgetPlaced(main(), saved, "w", false), "widget", "w")).toBe("taken_out");
    expect(rowChange(placeTopfi(main(), saved, { x: 10 }), saved, { kind: "topfi" })).toBe("moved");
    expect(rowChange(main(), saved, { kind: "topfi" })).toBeNull();
  });
});
