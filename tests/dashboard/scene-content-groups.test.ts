import { describe, expect, it } from "vitest";
import { contentPrint } from "../../src/channel/changes/print";
import { contentGroups, groupOfProblem, groupSummary, othersText } from "../../src/dashboard/scenes/scene-content-groups";
import { emptyDraft, isContentInvalid, pruneDraft, refuseContent, setWidgetContent, setWidgetPlaced, takenContent,
  type SceneData } from "../../src/dashboard/scenes/scene-draft";
import { rowLabel, sceneRows } from "../../src/dashboard/scenes/scene-rows";
import { takenContentText } from "../../src/dashboard/scenes/scene-texts";
import { hotWordsFields, itemValues, textImageFields } from "../../src/dashboard/widgets/widget-values";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { EditorMedia } from "../../src/dashboard/editor/preview";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import type { WidgetView } from "../../src/shared/widgets";
import { irl, scene, widget as sceneWidget } from "./scene-editor-utils";

const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };
const widget = (patch: Partial<WidgetView> = {}, places = [inMain]): WidgetView => {
  const made = sceneWidget(places, patch);
  return { ...made, content_print: contentPrint({ name: made.name, settings: made.settings }) };
};
const hot = (settings: Record<string, unknown> = {}, patch: Partial<WidgetView> = {}) =>
  widget({ settings: { ...defaultHotWordsSettings(), ...settings }, ...patch });
const item = (text: string) => ({ ...defaultTextImageItem(), text });
const banner = (settings: Record<string, unknown> = {}) => widget({ id: 8, record_id: "record-b", kind: "text_image", name: "Banner",
  settings: { ...defaultTextImageSettings(), ...settings } });
const page = (patch: Partial<WidgetView> = {}) => widget({ id: 9, record_id: "record-c", kind: "web_page", name: "Chat-Box",
  settings: { w: 800, h: 600 }, address_host: "alt.example.com", address_revision: 4, ...patch });
const stand = (...widgets: WidgetView[]): SceneData =>
  ({ alerts: [], widgets, scenes: [scene(), irl()], mainSize: { w: 1920, h: 1080 }, topfi: { x: 60, y: 30, sw: 20 } });

describe("Eingeklappte Gruppen", () => {
  it("nennt je Art ihre Gruppen", () => {
    expect(contentGroups("text_image")).toEqual(["style", "setup"]);
    expect(contentGroups("hot_words")).toEqual(["chat", "lists"]);
    expect(contentGroups("web_page")).toEqual(["hint"]);
    expect(contentGroups("etwas_neues")).toEqual([]);
  });

  it("nennt den Stand in einer Zeile", () => {
    const items = [itemValues(item("Eins")), { ...itemValues(item("Zwei")), size: "l" as const }];
    const values = { ...textImageFields.read({}), name: "Banner", items };
    expect(groupSummary("style", values, 0)).toBe("Eintrag 1 · Schibsted Grotesk · Mittel");
    expect(groupSummary("style", values, 1)).toBe("Eintrag 2 · Schibsted Grotesk · Groß");
    // Nach dem Löschen zeigt die Auswahl auf einen Eintrag, den es nicht mehr gibt.
    expect(groupSummary("style", values, 7)).toBe("Eintrag 2 · Schibsted Grotesk · Groß");
    expect(groupSummary("style", { ...values, items: [] }, 0)).toBe("Noch kein Eintrag");
    expect(groupSummary("setup", { ...values, format: "strip", schedule: true, every_min: "20", rotate_s: "12" }, 0))
      .toBe("Streifen 8:1 · alle 20 min · Wechsel 12 s");
    expect(groupSummary("setup", { ...values, format: "strip", schedule: false, items: items.slice(1) }, 0)).toBe("Streifen 8:1 · dauernd");
    const words = { ...hotWordsFields.read({}), name: "Wörter" };
    expect(groupSummary("chat", { ...words, operators: "broadcaster" }, 0)).toBe("nur Streamer · !hotwords");
    expect(groupSummary("lists", { ...words, extra_fillers: ["a", "b"], ignored_logins: ["bot"] }, 0)).toBe("2 Füllwörter · 1 Bot");
    expect(groupSummary("lists", { ...words, extra_fillers: ["a"], ignored_logins: [] }, 0)).toBe("1 Füllwort · keine Bots");
  });

  it("weiß, in welcher Gruppe ein Fehler steht", () => {
    expect(groupOfProblem("text_image", "items[0].text")).toBeNull();
    expect(groupOfProblem("text_image", "items[1].color")).toBe("style");
    for (const field of ["name", "format", "rotate_s", "schedule.every_min", "schedule"]) expect(groupOfProblem("text_image", field)).toBe("setup");
    expect(groupOfProblem("hot_words", "name")).toBeNull();
    expect(groupOfProblem("hot_words", "operators")).toBe("chat");
    expect(groupOfProblem("hot_words", "ignored_logins[3]")).toBe("lists");
    expect(groupOfProblem("web_page", "name")).toBeNull();
  });
});

describe("Der fremde Wert je Feld", () => {
  const media: EditorMedia[] = [{ id: 4, kind: "image", name: "Logo", url: "/bild/4", mime: "image/png", bytes: 1, duration_ms: null }];
  it("nennt ihn so, wie das Feld ihn zeigt", () => {
    const words = hot({ entries: 9, min_persons: 5, auto_hide_min: null, operators: "broadcaster", extra_fillers: ["lol", "gg"], ignored_logins: [] }, { name: "Neu" });
    expect(["name", "entries", "min_persons", "auto_hide_min", "operators", "extra_fillers", "ignored_logins"].map((field) => othersText(field, words, media)))
      .toEqual(["Name: Neu", "Einträge: 9", "Wort erscheint ab: 5 Personen", "Selbst ausblenden nach: nach 6 Stunden", "Im Chat bedienen: nur Streamer",
        "Eigene Füllwörter: lol, gg", "Bots, die nicht zählen: keine"]);
    expect(othersText("auto_hide_min", hot({ auto_hide_min: 10 }), media)).toBe("Selbst ausblenden nach: 10 Minuten");
    const strip = banner({ items: [item("Hallo\nWelt"), { ...defaultTextImageItem(), media_id: 4 }, { ...defaultTextImageItem(), media_id: 5 }],
      format: "strip", schedule: { every_min: 20, for_s: 30 }, rotate_s: 12 });
    expect(["items", "format", "schedule", "rotate_s"].map((field) => othersText(field, strip, media)))
      .toEqual(["Einträge: Hallo, Logo, Bild", "Format: Streifen 8:1", "Zeigen: alle 20 Min. für 30 s", "Wechsel: alle 12 Sekunden"]);
    expect(othersText("schedule", banner(), media)).toBe("Zeigen: dauernd");
    expect(othersText("items", banner(), media)).toBe("Einträge: keine");
    expect(othersText("w", page(), media)).toBe("Breite: 800 Pixel");
  });

  it("zählt den Rest einer langen Liste", () => {
    const words = Array.from({ length: 9 }, (_, index) => `wort${String(index + 1)}`);
    expect(othersText("extra_fillers", hot({ extra_fillers: words }), [])).toBe("Eigene Füllwörter: wort1, wort2, wort3, wort4, wort5 und 4 weitere");
  });

  it("nennt von der Adresse nur den Host", () => {
    expect(othersText("address", page(), [])).toBe("Adresse: alt.example.com");
    expect(othersText("address", page({ address_host: null }), [])).toBe("Adresse: gesperrt");
    expect(othersText("address", page({ address_host: null, address_revision: null }), [])).toBe("Adresse: keine");
  });
});

describe("Von nebenan Übernommenes", () => {
  const edit = (saved: SceneData, inputs: Record<string, unknown>, id = "record-a") => setWidgetContent(emptyDraft("main"), saved, id, { inputs });

  it("nennt nur, was hier nicht geändert ist, und nur einmal", () => {
    const draft = edit(stand(hot()), { entries: "7" });
    const after = stand(hot({ entries: 9, min_persons: 5 }, { name: "Von nebenan" }));
    const merged = pruneDraft(draft, after);
    expect(takenContent(draft, merged)).toEqual([{ name: "Von nebenan", fields: ["name", "min_persons"] }]);
    expect(takenContentText(takenContent(draft, merged))).toBe("„Von nebenan“: Name und Wort erscheint ab von nebenan übernommen.");
    expect(takenContent(merged, pruneDraft(merged, after))).toEqual([]);
    expect(takenContent(merged, setWidgetContent(merged, after, "record-a", { inputs: { entries: "8" } }))).toEqual([]);
  });

  it("nennt eine neuere Adresse, wenn hier keine getippt ist, und sonst nichts von ihr", () => {
    const draft = edit(stand(page()), { w: "900" }, "record-c");
    const merged = pruneDraft(draft, stand(page({ address_revision: 7 })));
    expect(takenContentText(takenContent(draft, merged))).toBe("„Chat-Box“: Adresse von nebenan übernommen.");
    const typed = edit(stand(page()), { address: "https://example.com/geheim" }, "record-c");
    expect(takenContent(typed, pruneDraft(typed, stand(page({ address_revision: 7 }))))).toEqual([]);
  });

  it("schweigt ohne fremde Änderung und bei strittigen Feldern", () => {
    const draft = edit(stand(hot()), { entries: "7" });
    const contested = pruneDraft(draft, stand(hot({ entries: 9 })));
    expect(takenContent(draft, contested)).toEqual([]);
    expect(takenContent(emptyDraft("main"), draft)).toEqual([]);
    expect(takenContent(draft, emptyDraft("main"))).toEqual([]);
  });
});

describe("Ungültiger Inhalt an der Zeile", () => {
  const saved = stand(hot());
  const edit = (patch: Parameters<typeof setWidgetContent>[3]) => setWidgetContent(emptyDraft("main"), saved, "record-a", patch);
  const rows = (draft: ReturnType<typeof edit>, isPeeking = false) => sceneRows({ sceneKey: "main", alerts: [], widgets: saved.widgets!, topfiScene: "irl",
    draft, saved, conflicts: [], isPeeking }).map((row) => rowLabel(row));

  it("steht dort, solange etwas nicht gilt, abgelehnt oder nicht hinzugefügt ist", () => {
    const wrong = edit({ inputs: { entries: "99" } });
    expect(rows(wrong)).toEqual(["Wortliste, Eingabe prüfen, Inhalt geändert, an"]);
    expect(rows(wrong, true)).toEqual(["Wortliste, an"]);
    expect(isContentInvalid(edit({ inputs: { entries: "7" } }), "record-a")).toBe(false);
    expect(isContentInvalid(edit({ typed: { extra_fillers: "ähm" } }), "record-a")).toBe(true);
    expect(isContentInvalid(refuseContent(edit({ inputs: { name: "Neu" } }), 7, [{ field: "widgets[0].name", code: "duplicate" }]), "record-a")).toBe(true);
    expect(isContentInvalid(setWidgetPlaced(wrong, saved, "record-a", false), "record-a")).toBe(false);
    expect(isContentInvalid(emptyDraft("main"), "record-a")).toBe(false);
  });
});
