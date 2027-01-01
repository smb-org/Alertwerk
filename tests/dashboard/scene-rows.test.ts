import { describe, expect, it } from "vitest";
import { emptyDraft, placeAlert, placeWidget, setAlertOn, setAlertPlaced, setWidgetPlaced, setWidgetShown, applyDraft, bringTopfi, type SceneData,
  type SceneDraft } from "../../src/dashboard/scenes/scene-draft";
import { conflictsOf } from "../../src/dashboard/scenes/scene-conflicts";
import { addPendingSceneRule, createSceneRule } from "../../src/dashboard/scenes/scene-new-alert";
import { newlyNowhere, rowLabel, rowTitle, sceneRows, type SceneRow } from "../../src/dashboard/scenes/scene-rows";
import { nowhereCountText } from "../../src/dashboard/scenes/scene-texts";
import type { AlertPlaceInfo } from "../../src/shared/overlays";
import { alertWith, irl, scene, widget } from "./scene-editor-utils";

const size = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const at = (overlay: string, on = true): AlertPlaceInfo => ({ overlay, on, place: null });
const alert = (id: number, name: string, places: AlertPlaceInfo[]) => alertWith(size, [], { id, record_id: `a-${String(id)}`, name, places });
const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };

const saved: SceneData = {
  alerts: [alert(1, "Raid", [at("main")]), alert(2, "Sub", [at("main"), at("irl")]), alert(3, "Bits", [at("main", false)]), alert(4, "Gift", [])],
  widgets: [widget([inMain]), widget([], { id: 8, record_id: "w-8", name: "Zitat" })],
  scenes: [scene(), irl()], mainSize: { w: 1920, h: 1080 }, topfi: { x: 60, y: 30, sw: 20 }
};

function rowsOf(draft: SceneDraft, stand = saved, isPeeking = false) {
  const view = isPeeking ? stand : applyDraft(draft, stand);
  return sceneRows({ sceneKey: "main", alerts: view.alerts!, widgets: view.widgets!,
    topfiScene: view.scenes!.find(({ topfi }) => topfi)!.key, draft, saved: stand, conflicts: conflictsOf(draft, stand), isPeeking });
}
const named = (rows: readonly SceneRow[], name: string) => rows.find((row) => row.name === name)!;
const main = () => emptyDraft("main");

describe("Zeilen der Szene", () => {
  it("nennen in der Reihenfolge Widgets, Topfi, Alerts nur, was hier liegt", () => {
    expect(rowsOf(main()).map(({ name, status }) => [name, status])).toEqual([["Wortliste", "here"], ["Topfi", "here"], ["Raid", "here"],
      ["Sub", "here"], ["Bits", "here"]]);
  });

  it("sagen den Zustand in Worten", () => {
    expect(rowsOf(main()).map((row) => rowLabel(row))).toEqual(["Wortliste, an", "Topfi, wenn Topfi spricht", "Raid, spielt hier",
      "Sub, spielt hier", "Bits, aus, spielt nirgends"]);
  });

  it("halten Entferntes an seiner Stelle", () => {
    const rows = rowsOf(setWidgetPlaced(setAlertPlaced(main(), saved, "a-2", false), saved, "record-a", false));
    expect(rows.map(({ name, status }) => [name, status])).toEqual([["Wortliste", "removed"], ["Topfi", "here"], ["Raid", "here"],
      ["Sub", "removed"], ["Bits", "here"]]);
    expect(rowLabel(named(rows, "Sub"))).toBe("Sub, wird entfernt");
  });

  it("nennen mehrere Änderungen alle, die erste zuerst", () => {
    const draft = setAlertOn(placeAlert(main(), saved, "a-2", { x: 33 }), saved, "a-2", false);
    const row = named(rowsOf(draft), "Sub");
    expect(row.marks).toEqual(["neuer Platz", "wird ausgeschaltet"]);
    expect(rowLabel(row)).toBe("Sub, neuer Platz, wird ausgeschaltet");
    expect(rowTitle(row)).toBe("neuer Platz · wird ausgeschaltet");
  });

  it("nennen beim Widget den Grund, aus dem es sich nicht zeigen lässt", () => {
    const stand = { ...saved, widgets: [widget([inMain], { chat: "unauthorized", shown_in: [] })] };
    expect(rowLabel(rowsOf(main(), stand)[0]!)).toBe("Wortliste, aus, Kanal ist nicht autorisiert");
  });

  it("sagen zu einem Hinzugefügten, dass es dazukommt, und „aus“ nur, wenn es aus ist", () => {
    const added = setWidgetPlaced(main(), saved, "w-8", true);
    expect(rowLabel(named(rowsOf(added), "Zitat"))).toBe("Zitat, kommt dazu");
    expect(rowLabel(named(rowsOf(setWidgetShown(added, saved, "w-8", false)), "Zitat"))).toBe("Zitat, kommt dazu, aus");
  });

  it("zeigt den ausstehenden Auslöser an der Zeile und nennt die noch kommende Regel", () => {
    const rule = createSceneRule({ id: 1, record_id: "a-1" }, "channel.raid", "rule-created");
    const row = named(rowsOf(addPendingSceneRule(main(), rule, "Raid")), "Raid");
    expect(row.icon).toEqual({ type: "alert", event: "channel.raid" });
    expect(rowLabel(row)).toBe("Raid, Regel kommt dazu");
  });

  it("nennt die Regel nicht zusätzlich, wenn ein anderer Platz schon geändert ist", () => {
    const rule = createSceneRule({ id: 1, record_id: "a-1" }, "channel.raid", "rule-created");
    const draft = addPendingSceneRule(placeAlert(main(), saved, "a-1", { x: 25 }), rule, "Raid");
    const row = named(rowsOf(draft), "Raid");

    expect(row.marks).toEqual(["neuer Platz"]);
    expect(rowLabel(row)).toBe("Raid, neuer Platz, spielt hier");
    expect(rowLabel(row)).not.toContain("Regel kommt dazu");
  });

  it("nennen Topfi, der hierher zieht", () => {
    const stand = { ...saved, scenes: [scene({ topfi: false }), irl({ topfi: true })] };
    expect(rowsOf(main(), stand).some(({ target }) => target === "topfi")).toBe(false);
    expect(rowLabel(named(rowsOf(bringTopfi(main(), stand), stand), "Topfi"))).toBe("Topfi, zieht hierher");
  });

  it("behalten, was nebenan entfernt und hier geändert ist", () => {
    const draft = placeWidget(main(), saved, "record-a", { x: 50 });
    const row = named(rowsOf(draft, { ...saved, widgets: [widget([])] }), "Wortliste");
    expect(row.status).toBe("taken_out");
    expect(rowLabel(row)).toBe("Wortliste, nebenan entfernt, deine Änderung ist nicht gespeichert");
  });

  it("zeigen beim gespeicherten Stand nichts vom Entwurf", () => {
    const draft = setAlertPlaced(placeAlert(main(), saved, "a-2", { x: 33 }), saved, "a-1", false);
    const rows = rowsOf(draft, saved, true);
    expect(rows.every(({ marks, status }) => marks.length === 0 && status === "here")).toBe(true);
  });
});

describe("„spielt dann nirgends“", () => {
  it("steht an der Zeile, wenn der letzte eingeschaltete Platz ausgeht oder wegfällt", () => {
    const draft = setAlertPlaced(setAlertOn(main(), saved, "a-1", false), saved, "a-3", false);
    const rows = rowsOf(draft);
    expect(named(rows, "Raid").nowhere).toBe("spielt dann nirgends");
    expect(rowLabel(named(rows, "Raid"))).toBe("Raid, wird ausgeschaltet, spielt dann nirgends");
    // Bits spielte schon vorher nirgends.
    expect(named(rows, "Bits").nowhere).toBe("spielt nirgends");
    expect(newlyNowhere(applyDraft(draft, saved).alerts!, saved.alerts)).toBe(1);
  });

  it("zählt nicht, was woanders noch spielt", () => {
    const draft = setAlertPlaced(main(), saved, "a-2", false);
    expect(named(rowsOf(draft), "Sub").nowhere).toBeNull();
    expect(newlyNowhere(applyDraft(draft, saved).alerts!, saved.alerts)).toBe(0);
  });

  it("nennt die Zahl in Worten", () => {
    expect([1, 2].map(nowhereCountText)).toEqual(["1 Alert spielt dann nirgends", "2 Alerts spielen dann nirgends"]);
  });
});

it("gleichen den Entwurf für alle Zeilen nur einmal ab", () => {
  /** Wie oft der Aufbau alle Einträge des Entwurfs durchgeht. */
  const sweepsFor = (count: number): number => {
    const stand = { ...saved, alerts: Array.from({ length: count }, (_, index) => alert(index + 1, `Alert ${String(index)}`, [at("main")])) };
    const draft = setAlertOn(main(), stand, "a-1", false);
    const view = applyDraft(draft, stand);
    let sweeps = 0;
    const counted = { ...draft, alerts: new Proxy(draft.alerts, { ownKeys: (entries) => { sweeps += 1; return Reflect.ownKeys(entries); } }) };
    const rows = sceneRows({ sceneKey: "main", alerts: view.alerts!, widgets: [], topfiScene: "irl", draft: counted, saved: stand,
      conflicts: [], isPeeking: false });
    expect(rows).toHaveLength(count);
    expect(rows[0]!.marks).toEqual(["wird ausgeschaltet"]);
    return sweeps;
  };
  expect(sweepsFor(100)).toBe(sweepsFor(2));
});
