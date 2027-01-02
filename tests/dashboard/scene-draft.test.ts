import { describe, expect, it } from "vitest";
import {
  applyDraft, bringTopfi, dropRemoved, emptyDraft, holdElement, isEmptyDraft, placeAlert, placeElement, placeTopfi, placeWidget, pruneDraft, removedHere,
  replaceWidgetWithCopy, requestBody, resizeScene, rowChanges, setAlertOn, setAlertPlaced, setWidgetContent, setWidgetPlaced, setWidgetShown,
  takenOutElements, type SceneData, type SceneDraft
} from "../../src/dashboard/scenes/scene-draft";
import { conflictsOf, isContested, keepMine, reconcileDraft, takeTheirs } from "../../src/dashboard/scenes/scene-conflicts";
import type { OverlayInfo } from "../../src/shared/overlays";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { addPendingSceneRule, createSceneRule, hasSavedRuleRecord, pendingRuleForAlert } from "../../src/dashboard/scenes/scene-new-alert";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { defaultWebPageSettings } from "../../src/shared/web-page";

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
    expect(requestBody(draft, saved)).toEqual({ widgets: [{ id: 7, record_id: "w", placed: true, shown: "auto" }] });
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
    expect(shown.shown_in).toEqual(["irl"]);
  });

  it("shows an added widget unless it cannot be shown, and sends what its eye was switched to", () => {
    const added = setWidgetPlaced(irl(), saved, "w", true);
    const isShown = (draft: SceneDraft, stand: SceneData) => applyDraft(draft, stand).widgets![0]!.shown_in.includes("irl");
    const blocked = data({ widgets: [widget(7, "w", { chat: "no_slot" })] });
    expect(isShown(added, blocked)).toBe(false);
    expect(requestBody(added, blocked)!.widgets![0]!.shown).toBe("auto");
    // Fällt der Grund weg, geht es von selbst an.
    expect(isShown(added, saved)).toBe(true);
    const off = setWidgetShown(added, saved, "w", false);
    expect(isShown(off, saved)).toBe(false);
    expect(requestBody(off, saved)!.widgets![0]!.shown).toBe(false);
    expect(requestBody(setWidgetShown(off, saved, "w", true), saved)!.widgets![0]!.shown).toBe(true);
  });

  it("moves only the edited content to a copy and takes the original out of this scene", () => {
    const item = { ...defaultTextImageItem(), text: "Alter Text" };
    const original = widget(20, "copy-source", { kind: "text_image", name: "Banner", settings: { ...defaultTextImageSettings(), items: [item] },
      places: [{ overlay: "main", place: { x: 40, y: 30, sw: 20 } }, { overlay: "irl", place: { x: 4, y: 5, sw: 25 } }],
      shown_in: ["irl"], place: { x: 40, y: 30, sw: 20 } });
    const saved = data({ widgets: [original] });
    let draft = setWidgetContent(main(), saved, original.record_id, { inputs: {
      name: "Neuer Banner", items: [{ ...item, text: "Neuer Text" }] } });
    draft = placeWidget(draft, saved, original.record_id, { x: 70 });
    draft = setWidgetShown(draft, saved, original.record_id, true);
    const copy = widget(21, "copy-new", { kind: "text_image", name: "Neuer Banner (Kopie)", settings: original.settings,
      places: [], shown_in: [], content_print: "copy-print", place: DEFAULT_WIDGET_PLACE });

    const copied = replaceWidgetWithCopy(draft, saved, original.record_id, copy);
    expect(requestBody(copied, { ...saved, widgets: [...saved.widgets!, copy] })!.widgets).toEqual([
      { id: original.id, record_id: original.record_id, placed: false },
      { id: copy.id, record_id: copy.record_id, placed: true, shown: true,
        x: { from: DEFAULT_WIDGET_PLACE.x, to: 70 }, y: { from: DEFAULT_WIDGET_PLACE.y, to: 30 },
        sw: { from: DEFAULT_WIDGET_PLACE.sw, to: 20 },
        content: { from: "copy-print", name: "Neuer Banner",
          settings: { ...original.settings, items: [{ ...item, text: "Neuer Text" }] } } }
    ]);
    const applied = applyDraft(copied, { ...saved, widgets: [...saved.widgets!, copy] });
    expect(applied.widgets!.find(({ record_id }) => record_id === original.record_id)).toMatchObject({
      name: "Banner", settings: original.settings, places: [{ overlay: "irl" }], shown_in: ["irl"]
    });
    expect(applied.widgets!.find(({ record_id }) => record_id === copy.record_id)).toMatchObject({
      name: "Neuer Banner", settings: { ...original.settings, items: [{ ...item, text: "Neuer Text" }] },
      places: [{ overlay: "main", place: { x: 70, y: 30, sw: 20 } }], shown_in: ["main"]
    });
    const restored = setWidgetPlaced(copied, { ...saved, widgets: [...saved.widgets!, copy] }, original.record_id, true);
    expect(requestBody(restored, { ...saved, widgets: [...saved.widgets!, copy] })!.widgets).toEqual([
      { id: original.id, record_id: original.record_id, shown: true, x: { from: 40, to: 70 } },
      requestBody(copied, { ...saved, widgets: [...saved.widgets!, copy] })!.widgets![1]
    ]);
  });

  it("copies the refreshed place and eye unless this tab has its own changes", () => {
    const old = widget(20, "copy-source", { kind: "text_image", places: [{ overlay: "main", place: { x: 10, y: 20, sw: 30 } },
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], shown_in: ["irl"] });
    const saved = data({ widgets: [old] });
    const refreshed = widget(20, "copy-source", { kind: "text_image", places: [{ overlay: "main", place: { x: 60, y: 25, sw: 35 } },
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], shown_in: ["irl"], place: { x: 60, y: 25, sw: 35 } });
    const latest = data({ widgets: [refreshed] });
    const copy = widget(21, "copy-new", { kind: "text_image", name: "Widget copy", places: [], shown_in: [], place: DEFAULT_WIDGET_PLACE });

    const inherited = replaceWidgetWithCopy(main(), latest, old.record_id, copy);
    expect(requestBody(inherited, { ...latest, widgets: [...latest.widgets!, copy] })!.widgets![1]).toMatchObject({
      record_id: copy.record_id, placed: true, shown: false, x: { to: 60 }, y: { to: 25 }, sw: { to: 35 }
    });
    const mine = setWidgetShown(placeWidget(main(), saved, old.record_id, { x: 90 }), saved, old.record_id, true);
    const kept = replaceWidgetWithCopy(mine, latest, old.record_id, copy);
    expect(requestBody(kept, { ...latest, widgets: [...latest.widgets!, copy] })!.widgets![1]).toMatchObject({
      record_id: copy.record_id, placed: true, shown: true, x: { to: 90 }, y: { to: 25 }, sw: { to: 35 }
    });
  });

  it("moves a typed foreign address only to the copy and leaves it out of the removed original", () => {
    const original = widget(20, "page-source", { kind: "web_page", name: "Seite", settings: { ...defaultWebPageSettings() },
      address_host: "alt.example", address_revision: 4, places: [{ overlay: "main", place: { x: 40, y: 30, sw: 20 } },
        { overlay: "irl", place: { x: 4, y: 5, sw: 25 } }] });
    const saved = data({ widgets: [original] });
    const typedAddress = "https://neu.example/box?private=word";
    const draft = setWidgetContent(main(), saved, original.record_id, { inputs: { name: "Neue Seite", address: typedAddress } });
    const copy = widget(21, "page-copy", { kind: "web_page", name: "Neue Seite (Kopie)", settings: original.settings,
      address_host: "alt.example", address_revision: 9, places: [], shown_in: [], place: DEFAULT_WIDGET_PLACE });
    const copied = replaceWidgetWithCopy(draft, saved, original.record_id, copy);
    const sent = requestBody(copied, { ...saved, widgets: [...saved.widgets!, copy] })!.widgets!;

    expect(sent[0]).toEqual({ id: original.id, record_id: original.record_id, placed: false });
    expect(sent[1]).toMatchObject({ id: copy.id, record_id: copy.record_id, address: { to: typedAddress, from_revision: 9 } });
    expect(sent[1]).not.toHaveProperty("name");
    expect(applyDraft(copied, { ...saved, widgets: [...saved.widgets!, copy] }).widgets!
      .find(({ record_id }) => record_id === original.record_id)).toMatchObject({ address_host: "alt.example", name: "Seite" });
  });

  it("does not switch on a copy when the refreshed original is off or no longer here", () => {
    const original = widget(20, "copy-source", { kind: "text_image", places: [{ overlay: "main", place: { x: 30, y: 20, sw: 25 } },
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], shown_in: ["irl"] });
    const copy = widget(21, "copy-new", { kind: "text_image", places: [], shown_in: [], place: DEFAULT_WIDGET_PLACE });
    const off = replaceWidgetWithCopy(main(), data({ widgets: [original] }), original.record_id, copy);
    expect(requestBody(off, { ...data({ widgets: [original] }), widgets: [original, copy] })!.widgets![1]).toMatchObject({ shown: false });
    const gone = widget(20, "copy-source", { kind: "text_image", places: [{ overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], shown_in: ["irl"] });
    const unchanged = main();
    expect(replaceWidgetWithCopy(unchanged, data({ widgets: [gone] }), gone.record_id, copy)).toBe(unchanged);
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
      expect(reconcileDraft(draft, renamed)).toEqual({ draft: { ...draft, contested: true }, removed: [], conflicts: [], takenOut: [] });
    }
    const there = data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on: true, place: { x: 40, y: 20, sw: 30 } }] })] });
    expect(isEmptyDraft(pruneDraft(added, there))).toBe(true);
    expect(isEmptyDraft(pruneDraft(out, there))).toBe(true);
  });

  it("compares the place of one that someone else added meanwhile", () => {
    const draft = placeAlert(setAlertPlaced(irl(), saved, "a", true), saved, "a", { x: 50 });
    const there = data({ alerts: [alert(1, "a", { places: [{ overlay: "irl", on: true, place: { x: 8, y: 5, sw: 29 } }] })] });
    const result = reconcileDraft(draft, there);
    expect(result.conflicts).toEqual([{ kind: "alert", record_id: "a", name: "Alert a", theirs: { x: 8 } }]);
    expect(requestBody(result.draft, there)).toEqual({ alerts: [{ id: 1, record_id: "a", x: { from: 10, to: 50 } }] });
    expect(requestBody(keepMine(result.draft, there, result.conflicts), there)).toEqual({ alerts: [{ id: 1, record_id: "a", x: { from: 8, to: 50 } }] });
  });
});

describe("a new alert with a pending scene rule", () => {
  const created = alert(9, "created", { places: [] });
  const saved = data({ alerts: [...data().alerts!, created], rules: [] });
  const rule = createSceneRule(created, "channel.raid", "rule-created");
  const started = () => addPendingSceneRule(setAlertPlaced(emptyDraft("irl"), saved, created.record_id, true), rule, created.name);

  it("keeps the rule dirty even when another tab already placed and enabled the alert", () => {
    const before = started();
    const elsewhere = data({ alerts: [...saved.alerts!.filter(({ record_id }) => record_id !== created.record_id),
      alert(created.id, created.record_id, { places: [{ overlay: "irl", on: true, place: null }] })], rules: [] });
    const draft = pruneDraft(before, elsewhere);
    expect(draft.alerts.created).toBeUndefined();
    expect(isEmptyDraft(draft)).toBe(false);
    expect(requestBody(draft, elsewhere)).toEqual({ rules: [rule] });
  });

  it("keeps a removed or switched-off alert's rule resting, then reuses its record_id when restored", () => {
    const placed = started();
    const removed = setAlertPlaced(placed, saved, created.record_id, false);
    expect(isEmptyDraft(removed)).toBe(true);
    expect(requestBody(removed, saved)).toBeNull();
    expect(pendingRuleForAlert(removed, created.record_id)).toMatchObject({ record_id: rule.record_id, isResting: true });
    const restored = setAlertPlaced(removed, saved, created.record_id, true);
    expect(isEmptyDraft(restored)).toBe(false);
    expect(requestBody(restored, saved)?.rules).toEqual([rule]);

    const off = setAlertOn(placed, saved, created.record_id, false);
    expect(isEmptyDraft(off)).toBe(false);
    expect(requestBody(off, saved)).toEqual({ alerts: [{ id: created.id, record_id: created.record_id, placed: true, on: false }] });
    expect(pendingRuleForAlert(off, created.record_id)).toMatchObject({ record_id: rule.record_id, isResting: true });
    const on = setAlertOn(off, saved, created.record_id, true);
    expect(requestBody(on, saved)?.rules).toEqual([rule]);
  });

  it("keeps a saved alert's switch change without sending its resting rule", () => {
    const existing = alert(created.id, created.record_id, { places: [{ overlay: "irl", on: true, place: null }] });
    const there = data({ alerts: [...data().alerts!, existing], rules: [] });
    const pending = addPendingSceneRule(emptyDraft("irl"), rule, existing.name);
    const off = setAlertOn(pending, there, existing.record_id, false);

    expect(isEmptyDraft(off)).toBe(false);
    expect(pendingRuleForAlert(off, existing.record_id)).toMatchObject({ record_id: rule.record_id, isResting: true });
    expect(requestBody(off, there)).toEqual({ alerts: [{ id: existing.id, record_id: existing.record_id, on: false }] });
  });

  it("does not settle from another rule for the same alert, and settles by its own identity", () => {
    const draft = started();
    const otherKind = { record_id: "other-rule", event_type: "channel.follow", choices: [
      { actions: [{ type: "alert", alert_id: created.id }] }] };
    const disabledSameIdentity = { record_id: rule.record_id, event_type: rule.event_type, enabled: false,
      choices: [{ actions: [{ type: "alert", alert_id: created.id }] }] };
    const disabledOtherIdentity = { ...disabledSameIdentity, record_id: "disabled-rule" };
    const changedAfterWrite = { ...disabledSameIdentity, event_type: "channel.follow", choices: [] };
    expect(pruneDraft(draft, { ...saved, rules: [otherKind] })).toHaveProperty("pendingRules.rule-created");
    expect(pruneDraft(draft, { ...saved, rules: [disabledOtherIdentity] })).toHaveProperty("pendingRules.rule-created");
    expect(pruneDraft(draft, { ...saved, rules: [disabledSameIdentity] }).pendingRules).toEqual({});
    expect(pruneDraft(draft, { ...saved, rules: [changedAfterWrite] })).toHaveProperty("pendingRules.rule-created");
    expect(hasSavedRuleRecord({ ...saved, rules: [changedAfterWrite] }, rule.record_id)).toBe(true);
  });

  it("drops the rule with an alert deleted beside it and keeps two active rules in one request", () => {
    const second = alert(10, "created-two", { places: [] });
    const twoSaved = { ...saved, alerts: [...saved.alerts!, second] };
    const secondRule = createSceneRule(second, "channel.follow", "rule-created-two");
    const two = addPendingSceneRule(addPendingSceneRule(setAlertPlaced(setAlertPlaced(emptyDraft("irl"), twoSaved,
      created.record_id, true), twoSaved, second.record_id, true), rule, created.name), secondRule, second.name);
    expect(requestBody(two, twoSaved)?.rules).toEqual([rule, secondRule]);
    const gone = dropRemoved(two, { ...twoSaved, alerts: [second] });
    expect(gone.draft.pendingRules).toEqual({ "rule-created-two": expect.objectContaining({ record_id: secondRule.record_id }) });
    expect(gone.removed).toContainEqual({ kind: "alert", record_id: created.record_id, name: created.name });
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
      expect(rowChanges(draft, there(false), { kind: "alert", record_id: "a" })).toEqual(["switched_on"]);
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
    const takenOut = [{ kind: "alert", record_id: "a", name: "Alert a" }];
    expect(reconcileDraft(changed, gone)).toEqual({ draft: { ...changed, contested: true }, removed: [], conflicts: [], takenOut });
    expect(takenOutElements(changed, gone)).toEqual(takenOut);
    expect(takenOutElements(changed, saved)).toEqual([]);
    expect(rowChanges(changed, gone, { kind: "alert", record_id: "a" })).toEqual(["taken_out_elsewhere"]);
    expect(applyDraft(changed, gone).alerts![0]!.places).toEqual([{ overlay: "main", on: true, place: null }]);
    expect(requestBody(changed, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", on: true, x: { from: 10, to: 40 } }] });
    // Weiter ändern lässt er sich so nicht.
    expect(placeAlert(changed, gone, "a", { x: 50 })).toBe(changed);
  });

  it("keeps what a gesture was changing when it was taken out", () => {
    const held = holdElement("irl", saved, { kind: "alert", record_id: "a" })!;
    const draft = placeElement(emptyDraft("irl"), gone, held, { x: 40 });
    expect(takenOutElements(draft, gone).map(({ name }) => name)).toEqual(["Alert a"]);
    expect(requestBody(draft, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", x: { from: 10, to: 40 } }] });
  });

  it("comes back with its changes only when it is added, and is forgotten when it is taken out", () => {
    const added = setAlertPlaced(changed, gone, "a", true);
    expect(requestBody(added, gone)).toEqual({ alerts: [{ id: 1, record_id: "a", placed: true, on: true, x: { from: 10, to: 40 } }] });
    expect(isEmptyDraft(setAlertPlaced(changed, gone, "a", false))).toBe(true);
  });

  it("is an ordinary change again when someone puts it back", () => {
    expect(pruneDraft(changed, saved)).toBe(changed);
    expect(rowChanges(changed, saved, { kind: "alert", record_id: "a" })).toEqual(["moved", "switched_on"]);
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
    const { draft: contested, conflicts } = reconcileDraft(draft, grown);
    expect(contested.topfi).toEqual(draft.topfi);
    expect(conflicts).toEqual([{ kind: "topfi", theirs: { sw: 50 }, misfit: true }]);
    expect(keepMine(contested, grown, conflicts).topfi).toEqual({ y: { from: saved.topfi!.y, to: 120 / 1080 * 100 } });
    expect(isEmptyDraft(takeTheirs(contested, grown, conflicts))).toBe(true);
  });

  it("never adds an untouched topfi field by itself, only after a refused save", () => {
    const saved = data({ topfi: { x: 60, y: 20, sw: 20 } });
    const draft = placeTopfi(main(), saved, { sw: 40 });
    expect(Object.keys(draft.topfi!)).toEqual(["sw"]);
    const lowered = data({ topfi: { x: 60, y: 50, sw: 20 } });
    expect(pruneDraft(draft, lowered)).toBe(draft);
    expect(requestBody(draft, lowered)).toEqual({ topfi: { sw: { from: 20, to: 40 } } });
    const { draft: contested, conflicts } = reconcileDraft(draft, lowered);
    expect(contested.topfi).toEqual(draft.topfi);
    expect(conflicts).toEqual([{ kind: "topfi", theirs: { y: 50 }, misfit: true }]);
    const fitted = keepMine(contested, lowered, conflicts);
    expect(fitted.topfi).toEqual({ sw: { from: 20, to: 40 }, y: { from: 50, to: 312 / 1080 * 100 } });
    expect(reconcileDraft(fitted, lowered).conflicts).toEqual([]);
  });

  describe("taking the other side's topfi drops only what does not fit there", () => {
    const before = { x: 60, y: 5, sw: 20 };
    const placed = (...patches: Array<Partial<typeof before>>) =>
      patches.reduce((draft, patch) => placeTopfi(draft, data({ topfi: before }), patch), main());
    const x = { x: 10 };
    const keptX = { x: { from: 60, to: 10 } };
    it.each([
      ["own x and width, their y", [x, { sw: 40 }], { y: 50 }, keptX],
      ["own x and y, their width", [x, { y: 50 }], { sw: 50 }, keptX],
      ["own width and y, another y there", [{ sw: 40 }, { y: 10 }], { y: 60 }, undefined],
      ["own x, width and y, another y there", [x, { sw: 40 }, { y: 10 }], { y: 60 }, keptX],
      ["own x and width, their x and y", [x, { sw: 40 }], { x: 30, y: 50 }, undefined]
    ])("%s", (_name, patches, theirs, left) => {
      const now = data({ topfi: { ...before, ...theirs } });
      const { draft, conflicts } = reconcileDraft(placed(...patches), now);
      expect(conflicts).toHaveLength(1);
      const taken = takeTheirs(draft, now, conflicts);
      expect(taken.topfi).toEqual(left);
      expect(reconcileDraft(taken, now).conflicts).toEqual([]);
    });

    it("drops everything when topfi was moved to another scene", () => {
      const away = data({ topfi: { ...before, y: 50 }, scenes: [scene("main"), scene("irl", true)] });
      const { draft, conflicts } = reconcileDraft(placed(x, { sw: 40 }), away);
      expect(conflicts).toMatchObject([{ kind: "topfi", scene: "irl" }]);
      expect(takeTheirs(draft, away, conflicts).topfi).toBeUndefined();
    });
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
    expect(result.removed).toEqual([{ kind: "alert", record_id: "b", name: "Alert b" }]);
    expect(result.takenOut).toEqual([{ kind: "widget", record_id: "w", name: "Widget w" }]);
    expect(result.conflicts).toEqual([
      { kind: "size", theirs: { w: 1600, h: 400 } },
      { kind: "alert", record_id: "a", name: "Alert a", theirs: { x: 11 } },
      { kind: "topfi", theirs: {}, scene: "irl" }
    ]);
    const kept = keepMine(result.draft, fresh, result.conflicts);
    expect(requestBody(kept, fresh)).toEqual({
      size: { from: { w: 1600, h: 400 }, to: { w: 1080, h: 1080 } },
      alerts: [{ id: 1, record_id: "a", x: { from: 11, to: 40 } }],
      widgets: [{ id: 7, record_id: "w", x: { from: 1, to: 30 } }, { id: 8, record_id: "v", shown: false }],
      topfi: { placed: true, from: "irl", x: { from: saved.topfi!.x, to: 10 } }
    });
    expect(requestBody(takeTheirs(result.draft, fresh, result.conflicts), fresh)).toEqual({
      widgets: [{ id: 7, record_id: "w", x: { from: 1, to: 30 } }, { id: 8, record_id: "v", shown: false }] });
  });

  it("names nothing when all is reached or untouched", () => {
    const same = reconcileDraft(full(), saved);
    expect(same).toMatchObject({ removed: [], conflicts: [] });
    expect(same.draft).toEqual({ ...full(), contested: true });
    const out = setWidgetPlaced(main(), saved, "w", false);
    const taken = reconcileDraft(out, data({ widgets: [widget(7, "w", { places: [] })] }));
    expect(taken).toMatchObject({ removed: [], conflicts: [] });
    expect(isEmptyDraft(taken.draft)).toBe(true);
  });

  it("drops an alert replaced under the same id and place, and keeps the rest", () => {
    const fresh = data({ alerts: [alert(1, "other"), alert(2, "b")] });
    const result = reconcileDraft(full(), fresh);
    expect(result.removed).toEqual([{ kind: "alert", record_id: "a", name: "Alert a" }]);
    expect(Object.keys(result.draft.alerts)).toEqual(["b"]);
    expect(Object.keys(result.draft.widgets)).toEqual(["w", "v"]);
  });

  it("follows a record to its new number", () => {
    const saved = data();
    const draft = setWidgetShown(setAlertOn(main(), saved, "a", false), saved, "w", true);
    const restored = freeze(data({ alerts: [alert(11, "a"), alert(1, "other")], widgets: [widget(17, "w")] }));
    const left = reconcileDraft(freeze(draft), restored);
    expect(left).toMatchObject({ removed: [], conflicts: [], draft: { alerts: { a: { id: 11 } }, widgets: { w: { id: 17 } } } });
    expect(requestBody(draft, restored)).toEqual({ alerts: [{ id: 11, record_id: "a", on: false }],
      widgets: [{ id: 17, record_id: "w", shown: true }] });
  });

  it("keeps a widget the draft adds", () => {
    let draft = setWidgetPlaced(emptyDraft("irl"), saved, "w", true);
    draft = placeWidget(draft, saved, "w", { x: 50 });
    const result = reconcileDraft(draft, saved);
    expect(result).toMatchObject({ removed: [], conflicts: [] });
    expect(result.draft).toEqual({ ...draft, contested: true });
  });

  it("compares the place of an added widget that someone else added meanwhile", () => {
    const draft = placeWidget(setWidgetPlaced(emptyDraft("irl"), saved, "w", true), saved, "w", { x: 50 });
    const there = data({ widgets: [widget(7, "w", { places: [{ overlay: "irl", place: { x: 8, y: 5, sw: 29 } }] })] });
    const result = reconcileDraft(draft, there);
    expect(result.conflicts).toEqual([{ kind: "widget", record_id: "w", name: "Widget w", theirs: { x: 8 } }]);
    expect(requestBody(keepMine(result.draft, there, result.conflicts), there)).toEqual({ widgets: [{ id: 7, record_id: "w", x: { from: 8, to: 50 } }] });
  });

  it("takes the frame for an alert without an own place in a further scene", () => {
    const draft = placeAlert(emptyDraft("irl"), saved, "a", { x: 40 });
    expect(draft.alerts.a!.x).toEqual({ from: 10, to: 40 });
    const fresh = data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 12 } } })] });
    const result = reconcileDraft(draft, fresh);
    expect(result.conflicts).toMatchObject([{ record_id: "a", theirs: { x: 12 } }]);
    expect(result.draft.alerts.a!.x).toEqual({ from: 10, to: 40 });
  });

  it("leaves what is not loaded", () => {
    const draft = full();
    const result = reconcileDraft(draft, { mainSize: saved.mainSize });
    expect(result).toMatchObject({ draft, removed: [], conflicts: [] });
  });
});

describe("dropping what is gone", () => {
  const draftOf = (saved: SceneData): SceneDraft => {
    let draft = setAlertOn(placeAlert(main(), saved, "a", { x: 40 }), saved, "b", false);
    draft = placeWidget(setWidgetShown(draft, saved, "w", true), saved, "v", { y: 9 });
    return placeTopfi(draft, saved, { x: 10 });
  };

  it("names only what is deleted and keeps the rest with its first from, also what lies elsewhere", () => {
    const draft = freeze(draftOf(data()));
    const saved = freeze(data({
      alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x: 25 } } })],
      widgets: [widget(7, "w"), widget(8, "v", { places: [] })],
      scenes: [scene("main"), scene("irl", true)]
    }));
    const { draft: left, removed } = dropRemoved(draft, saved);
    expect(removed.map(({ kind, name }) => [kind, name])).toEqual([["alert", "Alert b"]]);
    expect(left).toEqual({ ...draft, alerts: { a: draft.alerts.a } });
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
    const at = (draft: SceneDraft, kind: "alert" | "widget", record: string) => rowChanges(draft, saved, { kind, record_id: record });
    expect(at(main(), "alert", "a")).toEqual([]);
    expect(at(setAlertOn(irl(), saved, "a", true), "alert", "a")).toEqual(["switched_on"]);
    expect(at(setAlertOn(main(), saved, "a", false), "alert", "a")).toEqual(["switched_off"]);
    expect(at(placeAlert(main(), saved, "a", { x: 40 }), "alert", "a")).toEqual(["moved"]);
    expect(at(placeAlert(irl(), saved, "a", { x: 40 }), "alert", "a")).toEqual(["moved"]);
    expect(at(setWidgetShown(main(), saved, "w", true), "widget", "w")).toEqual(["switched_on"]);
    expect(at(setWidgetShown(main(), saved, "v", false), "widget", "v")).toEqual(["switched_off"]);
    expect(at(placeWidget(main(), saved, "v", { x: 40 }), "widget", "v")).toEqual(["moved"]);
    expect(at(placeWidget(main(), saved, "w", { x: 40 }), "widget", "w")).toEqual(["moved"]);
    const away = data({ alerts: [alert(1, "a", { places: [] })] });
    const joined = setAlertPlaced(main(), away, "a", true);
    expect(rowChanges(joined, away, { kind: "alert", record_id: "a" })).toEqual(["added"]);
    expect(rowChanges(setAlertOn(joined, away, "a", false), away, { kind: "alert", record_id: "a" })).toEqual(["added"]);
    expect(at(setAlertPlaced(main(), saved, "a", false), "alert", "a")).toEqual(["taken_out"]);
    const added = setWidgetPlaced(irl(), saved, "w", true);
    expect(at(added, "widget", "w")).toEqual(["added"]);
    expect(at(setWidgetShown(added, saved, "w", true), "widget", "w")).toEqual(["added"]);
    expect(at(setWidgetPlaced(main(), saved, "w", false), "widget", "w")).toEqual(["taken_out"]);
    expect(rowChanges(placeTopfi(main(), saved, { x: 10 }), saved, { kind: "topfi" })).toEqual(["moved"]);
    expect(rowChanges(main(), saved, { kind: "topfi" })).toEqual([]);
  });
});

describe("resting inputs", () => {
  const away = [{ overlay: "irl", on: false, place: null }];
  const saved = freeze(data({ widgets: [widget(7, "w"), widget(8, "v", { shown_in: ["main"] })] }));
  /** Tab 2 hat beide aus der ersten Szene genommen. */
  const takenOut = freeze(data({ alerts: [alert(1, "a", { places: away })], widgets: [widget(8, "v", { places: [], shown_in: [] })] }));
  type Way = readonly ["alert" | "widget", string, (d: SceneDraft, s: SceneData, placed: boolean) => SceneDraft, (d: SceneDraft, s: SceneData) => SceneDraft];
  const ways: readonly Way[] = [
    ["alert", "a", (d, s, placed) => setAlertPlaced(d, s, "a", placed), (d, s) => setAlertOn(placeAlert(d, s, "a", { x: 40 }), s, "a", false)],
    ["widget", "v", (d, s, placed) => setWidgetPlaced(d, s, "v", placed), (d, s) => setWidgetShown(placeWidget(d, s, "v", { x: 40 }), s, "v", false)]
  ];
  const listOf = (kind: "alert" | "widget") => kind === "alert" ? "alerts" as const : "widgets" as const;

  it.each(ways)("keeps what was changed when %s is removed, sends only placed and brings it back", (kind, record, put, change) => {
    const changed = freeze(change(main(), saved));
    const removed = freeze(put(changed, saved, false));
    const [sent] = requestBody(removed, saved)![listOf(kind)]!;
    expect(sent).toEqual({ id: sent!.id, record_id: record, placed: false });
    expect(rowChanges(removed, saved, { kind, record_id: record })).toEqual(["taken_out"]);
    expect(removedHere(removed, saved)[listOf(kind)].map(({ record_id }) => record_id)).toEqual([record]);
    expect(removedHere(changed, saved)).toEqual({ alerts: [], widgets: [] });
    expect(put(removed, saved, true)).toEqual(changed);
  });

  it.each(ways)("lets the inputs of a removed %s rest once another tab has removed it too", (kind, record, put, change) => {
    const removed = put(change(main(), saved), saved, false);
    for (const resting of [pruneDraft(removed, takenOut), reconcileDraft(removed, takenOut).draft]) {
      expect(isEmptyDraft(resting)).toBe(true);
      expect(requestBody(resting, takenOut)).toBeNull();
      expect(takenOutElements(resting, takenOut)).toEqual([]);
      expect(rowChanges(resting, takenOut, { kind, record_id: record })).toEqual([]);
      expect(removedHere(resting, takenOut)).toEqual({ alerts: [], widgets: [] });
      expect(pruneDraft(resting, takenOut)).toBe(resting);
      const eye = kind === "alert" ? { on: false } : { shown: false };
      expect(requestBody(put(resting, takenOut, true), takenOut)![listOf(kind)]![0])
        .toMatchObject({ record_id: record, placed: true, x: { to: 40 }, ...eye });
    }
  });

  it.each(ways)("adds, moves, removes and adds %s again with its place and eye", (kind, record, put, change) => {
    const moved = freeze(change(put(main(), takenOut, true), takenOut));
    const out = freeze(put(moved, takenOut, false));
    expect(isEmptyDraft(out)).toBe(true);
    expect(requestBody(out, takenOut)).toBeNull();
    expect(applyDraft(out, takenOut)).toEqual(applyDraft(main(), takenOut));
    expect(put(out, takenOut, false)).toBe(out);
    expect(requestBody(put(out, takenOut, true), takenOut)).toEqual(requestBody(moved, takenOut));
    expect(rowChanges(out, takenOut, { kind, record_id: record })).toEqual([]);
  });

  it.each(ways)("keeps a changed %s that another tab removed, and adds it back or forgets it", (kind, record, put, change) => {
    const changed = freeze(change(main(), saved));
    expect(dropRemoved(changed, takenOut)).toEqual({ draft: changed, removed: [] });
    expect(takenOutElements(changed, takenOut)).toMatchObject([{ kind, record_id: record }]);
    expect(rowChanges(changed, takenOut, { kind, record_id: record })).toEqual(["taken_out_elsewhere"]);
    expect(isEmptyDraft(changed)).toBe(false);
    expect(requestBody(put(changed, takenOut, true), takenOut)![listOf(kind)]![0]).toMatchObject({ placed: true, x: { to: 40 } });
    expect(put(changed, takenOut, false)).toEqual(main());
  });

  it.each(ways)("drops the inputs of a removed or resting %s only when the record is gone", (kind, record, put, change) => {
    const removed = put(change(main(), saved), saved, false);
    const resting = pruneDraft(removed, takenOut);
    const nothing = data({ alerts: [], widgets: [] });
    for (const draft of [removed, resting]) {
      const left = dropRemoved(draft, nothing);
      expect(left.draft).toEqual(main());
      // Was ruht, hat niemand mehr vor sich.
      expect(left.removed).toHaveLength(draft === removed ? 1 : 0);
    }
    expect(dropRemoved(resting, { ...nothing, [listOf(kind)]: undefined }).draft.scene).toBe("main");
    expect(record in resting[listOf(kind)]).toBe(true);
  });

  it("leaves the inputs alone when a new state happens to equal them", () => {
    const removed = setWidgetPlaced(placeWidget(main(), saved, "v", { x: 40 }), saved, "v", false);
    const there = data({ widgets: [widget(8, "v", { places: [{ overlay: "main", place: { x: 40, y: 2, sw: 20 } }] })] });
    expect(pruneDraft(removed, there)).toBe(removed);
    expect(isEmptyDraft(setWidgetPlaced(removed, there, "v", true))).toBe(true);
  });

  it("wakes them with the first change when somebody else has put the element back", () => {
    const resting = pruneDraft(setWidgetPlaced(placeWidget(main(), saved, "v", { x: 40 }), saved, "v", false), takenOut);
    expect(isEmptyDraft(pruneDraft(resting, saved))).toBe(true);
    expect(applyDraft(resting, saved).widgets![1]!.places[0]!.place.x).toBe(1);
    expect(requestBody(placeWidget(resting, saved, "v", { y: 9 }), saved)).toEqual({ widgets: [{ id: 8, record_id: "v",
      x: { from: 1, to: 40 }, y: { from: 2, to: 9 } }] });
  });

  it("keeps what a gesture was changing when the widget was taken out in the middle of it", () => {
    const held = holdElement("main", saved, { kind: "widget", record_id: "v" })!;
    const draft = placeElement(main(), takenOut, held, { x: 40 });
    expect(takenOutElements(draft, takenOut)).toMatchObject([{ record_id: "v" }]);
    expect(draft.widgets.v!.x).toEqual({ from: 1, to: 40 });
  });
});

describe("moving Topfi into the scene", () => {
  const saved = freeze(data());
  const moving = freeze(bringTopfi(emptyDraft("irl"), saved));

  it("only changes the draft, shows him here and sends where he was seen", () => {
    expect(requestBody(moving, saved)).toEqual({ topfi: { placed: true, from: "main" } });
    expect(rowChanges(moving, saved, { kind: "topfi" })).toEqual(["moved_here"]);
    expect(applyDraft(moving, saved).scenes!.map(({ topfi }) => topfi)).toEqual([false, true]);
    expect(bringTopfi(moving, saved)).toBe(moving);
    expect(bringTopfi(main(), saved)).toEqual(main());
    const placed = placeTopfi(moving, saved, { x: 10 });
    expect(requestBody(placed, saved)).toEqual({ topfi: { placed: true, from: "main", x: { from: saved.topfi!.x, to: 10 } } });
    expect(applyDraft(placed, saved).topfi!.x).toBeCloseTo(10, 5);
  });

  it("is done once he is here, and keeps a place", () => {
    const here = data({ scenes: [scene("main"), scene("irl", true)] });
    expect(isEmptyDraft(pruneDraft(moving, here))).toBe(true);
    expect(pruneDraft(placeTopfi(moving, saved, { x: 10 }), here).topfi).toEqual({ x: { from: saved.topfi!.x, to: 10 } });
  });

  it("waits for a decision when he is in a third scene by now", () => {
    const third = data({ scenes: [scene("main"), scene("irl"), scene("pause", true)] });
    const conflicts = conflictsOf(moving, third);
    expect(conflicts).toEqual([{ kind: "topfi", theirs: {}, scene: "pause" }]);
    expect(requestBody(keepMine(moving, third, conflicts), third)).toEqual({ topfi: { placed: true, from: "pause" } });
    expect(isEmptyDraft(takeTheirs(moving, third, conflicts))).toBe(true);
  });

  it("compares his place with the one he has in the other scene", () => {
    const placed = placeTopfi(moving, saved, { x: 10 });
    const shifted = data({ topfi: { ...saved.topfi!, x: 50 } });
    const { draft, conflicts } = reconcileDraft(placed, shifted);
    expect(conflicts).toEqual([{ kind: "topfi", theirs: { x: 50 } }]);
    expect(requestBody(takeTheirs(draft, shifted, conflicts), shifted)).toEqual({ topfi: { placed: true, from: "main" } });
  });

  it("keeps a move of him that he was taken away from in the middle of", () => {
    const held = holdElement("main", saved, { kind: "topfi" })!;
    const gone = data({ scenes: [scene("main"), scene("irl", true)] });
    const draft = placeElement(main(), gone, held, { x: 10 });
    expect(conflictsOf(draft, gone)).toMatchObject([{ kind: "topfi", scene: "irl" }]);
  });
});

describe("conflicts of place and size", () => {
  const saved = freeze(data());
  const draft = freeze(resizeScene(placeWidget(placeAlert(main(), saved, "a", { x: 40, y: 50 }), saved, "w", { x: 30 }), saved, { w: 1080, h: 1920 }));
  const at = (x: number, y = 20) => freeze(data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, x, y } } }), alert(2, "b")] }));

  it("only count after a refused save, and never move the from by themselves", () => {
    expect(conflictsOf(draft, at(70))).toEqual([]);
    const { draft: contested, conflicts } = reconcileDraft(draft, at(70));
    expect(conflicts).toEqual([{ kind: "alert", record_id: "a", name: "Alert a", theirs: { x: 70 } }]);
    expect(contested.alerts.a!.x).toEqual({ from: 10, to: 40 });
    expect(isContested(conflicts, { kind: "alert", record_id: "a" })).toBe(true);
    expect(isContested(conflicts, { kind: "widget", record_id: "w" })).toBe(false);
    // Auch noch ein Zug ist keine Entscheidung.
    expect(conflictsOf(placeAlert(contested, at(70), "a", { x: 45 }), at(70))).toHaveLength(1);
    expect(conflictsOf(contested, at(80))).toMatchObject([{ theirs: { x: 80 } }]);
    expect(conflictsOf(contested, at(10))).toEqual([]);
    expect(conflictsOf(contested, at(40))).toEqual([]);
  });

  it("do not include what only the other side has changed", () => {
    const wider = data({ alerts: [alert(1, "a", { doc: { layers: [], frame: { ...frame, sw: 80 } } })] });
    expect(reconcileDraft(draft, wider).conflicts).toEqual([]);
  });

  it("keep mine against exactly what was shown", () => {
    const { draft: contested, conflicts } = reconcileDraft(draft, at(70));
    const kept = keepMine(contested, at(80), conflicts);
    expect(kept.alerts.a).toMatchObject({ x: { from: 70, to: 40 }, y: { from: 20, to: 50 } });
    expect(reconcileDraft(kept, at(80)).conflicts).toMatchObject([{ theirs: { x: 80 } }]);
    expect(reconcileDraft(kept, at(70)).conflicts).toEqual([]);
  });

  it("take theirs for the named fields only", () => {
    const { draft: contested, conflicts } = reconcileDraft(draft, at(70));
    const taken = takeTheirs(contested, at(70), conflicts);
    expect(requestBody(taken, at(70))!.alerts).toEqual([{ id: 1, record_id: "a", y: { from: 20, to: 50 } }]);
    expect(taken.widgets).toEqual(draft.widgets);
    expect(taken.size).toEqual(draft.size);
  });

  it("name the size", () => {
    const grown = data({ mainSize: { w: 1280, h: 720 } });
    const { draft: contested, conflicts } = reconcileDraft(draft, grown);
    expect(conflicts).toEqual([{ kind: "size", theirs: { w: 1280, h: 720 } }]);
    expect(contested.size).toEqual(draft.size);
    expect(keepMine(contested, grown, conflicts).size).toEqual({ from: { w: 1280, h: 720 }, to: { w: 1080, h: 1920 } });
    expect(takeTheirs(contested, grown, conflicts).size).toBeUndefined();
  });

  it("leave out what is removed or resting, and find it again when it comes back", () => {
    const removed = setAlertPlaced(draft, saved, "a", false);
    const { draft: contested, conflicts } = reconcileDraft(removed, at(70));
    expect(conflicts).toEqual([]);
    expect(conflictsOf(setAlertPlaced(contested, at(70), "a", true), at(70))).toMatchObject([{ record_id: "a", theirs: { x: 70 } }]);
  });
});
