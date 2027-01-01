import { describe, expect, it } from "vitest";
import { extendSelection, movePlaces, selectionText, toggleAlert } from "../../src/dashboard/scenes/scene-selection";
import { dragTogether } from "../../src/editor";

describe("Auswahl", () => {
  it("wächst mit Umschalt und Pfeil und schrumpft auf dem Rückweg", () => {
    expect(extendSelection([41], 41, 42)).toEqual([41, 42]);
    expect(extendSelection([41, 42], 42, 43)).toEqual([41, 42, 43]);
    expect(extendSelection([41, 42, 43], 43, 42)).toEqual([41, 42]);
    // Von einer nur fokussierten Zeile aus kommen beide dazu; ein Widget oder Topfi bleibt nicht dabei.
    expect(extendSelection([], 41, 42)).toEqual([41, 42]);
    expect(extendSelection(["topfi"], 41, 42)).toEqual([41, 42]);
  });

  it("nimmt einen Alert dazu und wieder heraus; der zuletzt gewählte steht hinten", () => {
    expect(toggleAlert([41], 42)).toEqual([41, 42]);
    expect(toggleAlert([41, 42, 43], 42)).toEqual([41, 43]);
    expect(toggleAlert([41, 42, 43], 43)).toEqual([41, 42]);
    expect(toggleAlert([], 41)).toEqual([41]);
  });

  it("lässt den letzten stehen", () => expect(toggleAlert([41], 41)).toEqual([41]));

  it("mischt Alerts nicht mit einem Widget oder Topfi", () => {
    expect(toggleAlert(["widget:7"], 41)).toEqual([41]);
    expect(toggleAlert(["topfi"], 41)).toEqual([41]);
  });

  it("nennt die Zahl", () => expect([1, 3].map(selectionText)).toEqual(["1 Alert gewählt", "3 Alerts gewählt"]));
});

describe("Gemeinsames Verschieben", () => {
  const places = [{ x: 10, y: 20, sw: 40 }, { x: 140, y: -45, sw: 20 }];

  it("bewegt alle gleich weit", () => expect(movePlaces(places, 5, 0.5)).toEqual([{ x: 15, y: 20.5, sw: 40 }, { x: 145, y: -44.5, sw: 20 }]));

  it("hält alle an, sobald einer seine Grenze erreicht", () => {
    expect(movePlaces(places, 30, 0)).toEqual([{ x: 20, y: 20, sw: 40 }, { x: 150, y: -45, sw: 20 }]);
    expect(movePlaces(places, 0, -30)).toEqual([{ x: 10, y: 15, sw: 40 }, { x: 140, y: -50, sw: 20 }]);
    // Die andere Richtung hat ihre eigene Grenze.
    expect(movePlaces(places, 30, 3)).toEqual([{ x: 20, y: 23, sw: 40 }, { x: 150, y: -42, sw: 20 }]);
  });
});

describe("Gemeinsames Ziehen", () => {
  const starts = [{ x: 10, y: 10, w: 10, h: 10 }, { x: 30, y: 20, w: 10, h: 10 }];
  const other = { id: "44", x: 60, y: 70, w: 20, h: 20 };

  it("rastet mit der gemeinsamen Fläche an dem ein, was stehen bleibt", () => {
    // Rechte Kante der Fläche: 40; sie rastet bei 60 ein.
    const { geometries, guides } = dragTogether(starts, [other], 19.5, 0);
    expect(geometries.map(({ x, y }) => [x, y])).toEqual([[30, 10], [50, 20]]);
    expect(guides).toContainEqual({ axis: "x", value: 60 });
  });

  it("rastet auf Wunsch nicht ein", () => {
    const { geometries, guides } = dragTogether(starts, [other], 19.5, 0, true);
    expect(geometries.map(({ x }) => x)).toEqual([29.5, 49.5]);
    expect(guides).toEqual([]);
  });

  it("behält die Abstände auch an der Grenze", () => {
    const { geometries } = dragTogether(starts, [], 400, -400);
    expect(geometries.map(({ x, y }) => [x, y])).toEqual([[130, -50], [150, -40]]);
  });
});
