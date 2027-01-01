import { describe, expect, it } from "vitest";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { addBlockedReason, addStock, addView, type AddStock } from "../../src/dashboard/scenes/scene-add";
import { placeAddWindow } from "../../src/dashboard/scenes/scene-add-place";
import type { OverlayInfo } from "../../src/shared/overlays";
import { WIDGET_PLACE_LIMIT, type WidgetView } from "../../src/shared/widgets";

const scenes = [["main", "Gaming"], ["irl", "Just Chatting"], ["pause", "Pause"]]
  .map(([key, name]) => ({ key, name }) as OverlayInfo);

const alert = (id: number, name: string, places: Array<[string, boolean]>, event?: string): EditorAlert => ({ id,
  record_id: `a-${String(id)}`, name, places: places.map(([overlay, on]) => ({ overlay, on, place: null })),
  used_by: event ? [{ name: "Regel", event }] : [] }) as unknown as EditorAlert;

const widget = (id: number, name: string, overlays: string[], kind = "text_image"): WidgetView => ({ id, record_id: `w-${String(id)}`,
  name, kind, places: overlays.map((overlay) => ({ overlay, place: { x: 0, y: 0, sw: 10 } })), shown_in: [] }) as unknown as WidgetView;

const stock = (patch: Partial<Parameters<typeof addStock>[0]> = {}): AddStock => addStock({ sceneKey: "main", scenes, topfiScene: "irl",
  alerts: [alert(1, "Zug", [["irl", true]], "channel.hype_train.begin"), alert(2, "Dank", []), alert(3, "Äpfel", [["pause", false]], "channel.cheer"),
    alert(4, "Liegt hier", [["main", false]])],
  widgets: [widget(1, "Social-Leiste", []), widget(2, "Gleich geht’s los", ["pause"]), widget(3, "Abspann", ["irl", "pause"]),
    widget(4, "Hier", ["main"])],
  blockedReason: () => null, ...patch });

const names = (view: { entries: ReadonlyArray<{ name: string }> }) => view.entries.map(({ name }) => name);
const entry = (name: string, from = stock()) => from.entries.find((item) => item.name === name)!;

describe("Bestand", () => {
  it("nennt alles, was nicht in der Szene liegt: Topfi, Widgets, Alerts, erst was nirgends liegt, dann nach Namen", () => {
    expect(names(addView(stock(), "all", ""))).toEqual(["Topfi", "Social-Leiste", "Abspann", "Gleich geht’s los", "Dank", "Äpfel", "Zug"]);
    expect(addView(stock(), "all", "").entries.map(({ group }) => group))
      .toEqual(["topfi", "widgets", "widgets", "widgets", "alerts", "alerts", "alerts"]);
    // Zwei Dinge liegen hier: ein Widget und ein Alert.
    expect(stock().here).toBe(2);
  });

  it("zählt Topfi mit, wenn er hier liegt, und führt ihn dann nicht", () => {
    const here = stock({ topfiScene: "main" });
    expect(names(addView(here, "all", ""))).not.toContain("Topfi");
    expect(here.here).toBe(3);
  });

  it("nennt je Eintrag Art oder Auslöser und wo es sonst liegt", () => {
    expect(entry("Social-Leiste").detail).toBe("Text und Bild · liegt in keiner Szene");
    expect(entry("Abspann").detail).toBe("Text und Bild · liegt in Just Chatting, Pause");
    expect(entry("Zug").detail).toBe("Alert · Hype Train gestartet · liegt in Just Chatting");
    expect(entry("Äpfel").detail).toBe("Alert · Cheer · spielt nirgends");
    expect(entry("Dank").detail).toBe("Alert · ohne Auslöser · spielt nirgends");
    expect(entry("Topfi").detail).toBe("liegt in Just Chatting · zieht hierher um");
  });

  it("kommt ohne die Liste der Szenen aus", () => {
    expect(entry("Topfi", stock({ scenes: undefined })).detail).toBe("liegt in einer anderen Szene · zieht hierher um");
  });
});

describe("Filter und Suche", () => {
  it("zählt je Filter und blendet Topfi außerhalb von „Alle“ aus", () => {
    expect(addView(stock(), "all", "").counts).toEqual({ all: 7, widgets: 3, alerts: 3 });
    expect(names(addView(stock(), "widgets", ""))).toEqual(["Social-Leiste", "Abspann", "Gleich geht’s los"]);
    expect(names(addView(stock(), "alerts", ""))).toEqual(["Dank", "Äpfel", "Zug"]);
  });

  it.each([["abSPANN", ["Abspann"]], ["äpf", ["Äpfel"]], ["text und", ["Social-Leiste", "Abspann", "Gleich geht’s los"]],
    ["hype", ["Zug"]], ["alert", ["Dank", "Äpfel", "Zug"]], ["topfi", ["Topfi"]], ["  ", null], ["xyz", []]])(
    "findet mit %j nach Name, Art und Auslöser", (query, expected) => {
      const view = addView(stock(), "all", query);
      expect(names(view)).toEqual(expected ?? names(addView(stock(), "all", "")));
      expect(view.counts.all).toBe(view.entries.length);
    });
});

describe("Sperrgründe", () => {
  it(`sperrt ein Widget mit ${String(WIDGET_PLACE_LIMIT)} Plätzen und keines mit einem weniger`, () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => `s${String(index)}`);
    const full = stock({ widgets: [widget(1, "Voll", many(WIDGET_PLACE_LIMIT)), widget(2, "Fast voll", many(WIDGET_PLACE_LIMIT - 1))] });
    expect(entry("Voll", full).blocked).toBe(`Liegt schon in ${String(WIDGET_PLACE_LIMIT)} Szenen, mehr gehen nicht.`);
    expect(entry("Fast voll", full).blocked).toBeNull();
  });

  it("nennt den Grund eines gesperrten Editors an jedem Eintrag", () => {
    const reason = addBlockedReason({ isPeeking: true, isBusy: false, isReady: () => false });
    expect(stock({ blockedReason: reason }).entries.map(({ blocked }) => blocked))
      .toEqual(Array(7).fill("Du siehst den gespeicherten Stand."));
    expect(addBlockedReason({ isPeeking: false, isBusy: true, isReady: () => false })(1)).toBe("Gesperrt, bis die Szene neu geladen ist.");
    expect(addBlockedReason({ isPeeking: false, isBusy: false, isReady: () => false })(1)).toBe("Noch nicht geladen.");
    expect(addBlockedReason({ isPeeking: false, isBusy: false, isReady: () => true })(1)).toBeNull();
  });
});

describe("Lage des Fensters", () => {
  const viewport = { width: 1519, height: 739, offsetTop: 0 };
  const button = { left: 236, right: 350, top: 118, bottom: 150 };

  it("hängt unter dem Knopf, bündig mit der Spalte, 660 × 480", () => {
    expect(placeAddWindow({ viewport, button, column: { left: 102 } })).toEqual({ left: 102, top: 158, width: 660, height: 480 });
  });

  it("bleibt rechts und unten im Bild", () => {
    expect(placeAddWindow({ viewport, button, column: { left: 1400 } }).left).toBe(1519 - 660 - 10);
    expect(placeAddWindow({ viewport, button: { ...button, top: 600, bottom: 632 }, column: { left: 102 } }).top).toBe(600 - 8 - 480);
    expect(placeAddWindow({ viewport: { ...viewport, height: 560 }, button: { ...button, top: 300, bottom: 332 }, column: { left: 102 } }).top)
      .toBe(560 - 10 - 480);
  });

  it("ist in einem niedrigen Fenster so hoch wie die sichtbare Höhe ohne Rand", () => {
    expect(placeAddWindow({ viewport: { width: 1200, height: 420, offsetTop: 0 }, button, column: { left: 102 } }))
      .toMatchObject({ top: 10, height: 400 });
  });

  it("nimmt bis 899 px die ganze Breite und die sichtbare Höhe, auch über einer Bildschirmtastatur", () => {
    expect(placeAddWindow({ viewport: { width: 390, height: 844, offsetTop: 0 }, button, column: { left: 0 } }))
      .toEqual({ left: 8, top: 8, width: 374, height: 640 });
    expect(placeAddWindow({ viewport: { width: 390, height: 480, offsetTop: 120 }, button, column: { left: 0 } }))
      .toEqual({ left: 8, top: 128, width: 374, height: 464 });
    expect(placeAddWindow({ viewport: { width: 844, height: 390, offsetTop: 0 }, button, column: { left: 0 } }))
      .toEqual({ left: 8, top: 8, width: 828, height: 374 });
  });
});
